import { Actor, log } from 'apify';
import { Impit } from 'impit';
import { CookieJar } from 'tough-cookie';

import { fetchHtml } from './http.js';
import {
    applyFiltersToUrl,
    buildSearchPageUrl,
    compact,
    extractDetailDataFromServerVariables,
    extractListingDetailsFromHtmlFallback,
    extractListingsFromContent,
    hasNextPage,
    matchesFilters,
    parseServerVariables,
} from './utils.js';

await Actor.init();

const DEFAULT_START_URL = 'https://www.privateproperty.co.za/for-sale/south-africa/1';
const REQUEST_TIMEOUT_MS = 30000;

const mapLimit = async (items, limit, mapper) => {
    const results = new Array(items.length);
    let idx = 0;

    const workers = new Array(Math.max(1, limit)).fill(null).map(async () => {
        while (idx < items.length) {
            const current = idx;
            idx += 1;
            results[current] = await mapper(items[current], current);
        }
    });

    await Promise.all(workers);
    return results;
};

const run = async () => {
    let input = {};
    try {
        input = (await Actor.getInput()) || {};
    } catch (error) {
        // apify v4 throws NOT_FOUND when no input record exists; other input errors are fatal.
        if (error?.code !== 'NOT_FOUND') throw error;
    }

    const { results_wanted: resultsWantedRaw = 20, max_pages: maxPagesRaw = 10, startUrls, proxyConfiguration } = input;

    const COLLECT_DETAILS = true;
    const RESULTS_WANTED = Number.isFinite(+resultsWantedRaw)
        ? Math.max(1, +resultsWantedRaw)
        : Number.MAX_SAFE_INTEGER;
    const MAX_PAGES = Number.isFinite(+maxPagesRaw) ? Math.max(1, +maxPagesRaw) : 10;

    const rawStartUrls = Array.isArray(startUrls) ? startUrls : [];
    let suppliedStartUrlCount = 0;
    const initialUrls = [];

    for (const entry of rawStartUrls) {
        let raw = null;
        if (typeof entry === 'string') raw = entry;
        else if (entry && typeof entry === 'object') raw = entry.url;
        if (typeof raw !== 'string' || !raw.trim()) continue;
        suppliedStartUrlCount += 1;
        try {
            const parsed = new URL(raw.trim());
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('unsupported protocol');
            initialUrls.push(parsed.href);
        } catch {
            log.warning(`Skipping invalid start URL: ${raw.trim().slice(0, 120)}`);
        }
    }

    if (!initialUrls.length) {
        if (suppliedStartUrlCount > 0) {
            throw new Error('No valid start URLs provided. Supply valid PrivateProperty search URLs.');
        }
        initialUrls.push(DEFAULT_START_URL);
    }

    const isApifyCloud = Actor.isAtHome();
    const shouldUseApifyProxy = Boolean(proxyConfiguration?.useApifyProxy);
    const hasCustomProxyUrls = Array.isArray(proxyConfiguration?.proxyUrls) && proxyConfiguration.proxyUrls.length > 0;
    const proxyConf =
        (isApifyCloud && shouldUseApifyProxy) || hasCustomProxyUrls
            ? await Actor.createProxyConfiguration(proxyConfiguration)
            : undefined;

    // One Impit client per sticky session: reuses connection pool, Chrome TLS profile, cookies, and proxy IP.
    const clients = new Map();
    const getClient = async (sessionKey) => {
        let client = clients.get(sessionKey);
        if (!client) {
            if (clients.size >= 50) clients.clear();
            const proxyUrl = proxyConf ? await proxyConf.newUrl() : undefined;
            client = new Impit({
                browser: 'chrome',
                timeout: REQUEST_TIMEOUT_MS,
                cookieJar: new CookieJar(),
                ...(proxyUrl ? { proxyUrl } : {}),
            });
            clients.set(sessionKey, client);
        }
        return client;
    };

    const enrichWithDetails = async ({ listing, sessionKey }) => {
        if (!listing?.url) return { item: listing, enriched: false };

        let html;
        try {
            html = await fetchHtml({
                url: listing.url,
                referer: listing.source_search_url || listing.url,
                sessionKey,
                getClient,
                maxAttempts: 2,
            });
        } catch (error) {
            log.debug(`Detail fetch failed for ${listing.url}: ${error.message}`);
            return { item: listing, enriched: false };
        }

        const serverData = extractDetailDataFromServerVariables({
            html,
            pageUrl: listing.url,
            seedListing: listing,
        });
        const fallbackData = extractListingDetailsFromHtmlFallback({ html, pageUrl: listing.url });

        const hasServerData = Object.keys(serverData).length > 0;
        const hasFallbackData = Object.keys(fallbackData).length > 0;

        if (!hasServerData && !hasFallbackData) {
            log.debug(`Detail page had no extractable fields for ${listing.url}`);
            return { item: listing, enriched: false };
        }

        let fetchedVia;
        if (hasServerData) {
            fetchedVia = hasFallbackData
                ? 'server_variables_bundle_params+html_fallback'
                : 'server_variables_bundle_params';
        } else {
            fetchedVia = 'html_detail_fallback';
        }

        return {
            item: {
                ...listing,
                ...fallbackData,
                ...serverData,
                fetched_via: fetchedVia,
            },
            enriched: true,
        };
    };

    const seenKeys = new Set();
    let saved = 0;
    let successfulSearchPages = 0;
    let failedStartUrls = 0;
    let lastSearchError = null;
    const startedAt = Date.now();

    for (let i = 0; i < initialUrls.length && saved < RESULTS_WANTED; i++) {
        const rawSearchUrl = initialUrls[i];
        const baseSearchUrl = applyFiltersToUrl(rawSearchUrl, input);
        const sessionKey = `search_${i + 1}`;
        let searchUrlOk = false;

        log.info(`Processing search URL ${i + 1}/${initialUrls.length}: ${baseSearchUrl}`);

        for (let pageNo = 1; pageNo <= MAX_PAGES && saved < RESULTS_WANTED; pageNo++) {
            const pageUrl = buildSearchPageUrl(baseSearchUrl, pageNo);

            let html;
            try {
                html = await fetchHtml({
                    url: pageUrl,
                    referer: baseSearchUrl,
                    sessionKey,
                    getClient,
                    maxAttempts: 3,
                });
                successfulSearchPages += 1;
                searchUrlOk = true;
            } catch (error) {
                lastSearchError = error.message;
                if (error.status === 404 && pageNo > 1) {
                    log.info(`Reached end of results at page ${pageNo} (HTTP 404) for ${baseSearchUrl}.`);
                } else {
                    log.warning(`Failed to fetch page ${pageNo} for ${baseSearchUrl}: ${error.message}`);
                }
                break;
            }

            const pageItems = extractListingsFromContent({ html, pageUrl, pageNo });

            if (!pageItems.length) {
                const sv = parseServerVariables(html);
                if (sv?.bundleName === 'multi-search') {
                    log.info(`No listings on page ${pageNo} for ${baseSearchUrl}.`);
                } else {
                    log.warning(
                        `No listings and missing search bootstrap on page ${pageNo} for ${baseSearchUrl} (possible markup change).`,
                    );
                }
                break;
            }

            const uniqueItems = [];
            for (const item of pageItems) {
                const dedupeKey = item.listing_id || item.url;
                if (!dedupeKey || seenKeys.has(dedupeKey)) continue;
                seenKeys.add(dedupeKey);
                uniqueItems.push(item);
            }

            if (uniqueItems.length) {
                const remaining = RESULTS_WANTED - saved;
                const toPushBase = uniqueItems.slice(0, remaining);

                let toPush = toPushBase;
                let partialDetails = 0;
                if (COLLECT_DETAILS) {
                    toPush = await mapLimit(toPushBase, 3, async (listing) => {
                        const res = await enrichWithDetails({ listing, sessionKey });
                        if (!res.enriched) partialDetails += 1;
                        return res.item;
                    });
                }

                const compacted = toPush
                    .map((item) => compact(item))
                    .filter((item) => item && typeof item === 'object')
                    .filter((item) => matchesFilters(item, input));

                if (compacted.length) {
                    await Actor.pushData(compacted);
                    saved += compacted.length;
                    const partialNote = partialDetails ? `, ${partialDetails} partial detail(s)` : '';
                    log.info(
                        `Saved ${compacted.length} item(s) from page ${pageNo}${partialNote}. Total saved: ${saved}.`,
                    );
                } else {
                    log.info(`No items matched filters from page ${pageNo}.`);
                }
            } else {
                log.info(`Only duplicates found on page ${pageNo}.`);
            }

            if (saved >= RESULTS_WANTED) break;
            if (!hasNextPage(html)) break;
        }

        if (!searchUrlOk) failedStartUrls += 1;
    }

    const durationSec = Math.round((Date.now() - startedAt) / 1000);
    log.info(
        `Finished. Saved ${saved} item(s) in ${durationSec}s across ${initialUrls.length} start URL(s) (${failedStartUrls} failed).`,
    );

    if (saved === 0 && successfulSearchPages === 0) {
        throw new Error(
            `All start URLs failed to return a valid search page. Last error: ${lastSearchError || 'unknown'}`,
        );
    }
};

try {
    await run();
    await Actor.exit();
} catch (error) {
    log.error(`Run failed: ${error.message}`);
    process.exitCode = 1;
    await Actor.exit({ exitCode: 1, statusMessage: error.message });
}
