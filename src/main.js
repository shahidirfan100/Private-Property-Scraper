import vm from 'node:vm';

import { Actor, log } from 'apify';
import { load as cheerioLoad } from 'cheerio';
import { gotScraping } from 'got-scraping';
import { CookieJar } from 'tough-cookie';

await Actor.init();

const DEFAULT_START_URL = 'https://www.privateproperty.co.za/for-sale/south-africa/1';
const USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

const input = (await Actor.getInput()) || {};
const { results_wanted: resultsWantedRaw = 20, max_pages: maxPagesRaw = 10, startUrls, proxyConfiguration } = input;

const COLLECT_DETAILS = true;
const RESULTS_WANTED = Number.isFinite(+resultsWantedRaw) ? Math.max(1, +resultsWantedRaw) : Number.MAX_SAFE_INTEGER;
const MAX_PAGES = Number.isFinite(+maxPagesRaw) ? Math.max(1, +maxPagesRaw) : 10;

const initialUrls = [];
if (Array.isArray(startUrls) && startUrls.length) {
    for (const s of startUrls) {
        if (typeof s === 'string') initialUrls.push(s);
        else if (s && typeof s === 'object' && s.url) initialUrls.push(s.url);
    }
}
if (!initialUrls.length) initialUrls.push(DEFAULT_START_URL);

const proxyConf = proxyConfiguration ? await Actor.createProxyConfiguration({ ...proxyConfiguration }) : undefined;

const cleanText = (value) => {
    if (value === null || value === undefined) return null;
    const cleaned = String(value)
        .replace(/\u00A0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned || null;
};

const compact = (value) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed || undefined;
    }

    if (Array.isArray(value)) {
        const items = value.map((v) => compact(v)).filter((v) => v !== undefined);
        return items.length ? items : undefined;
    }

    if (typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            const cv = compact(v);
            if (cv !== undefined) out[k] = cv;
        }
        return Object.keys(out).length ? out : undefined;
    }

    return value;
};

const parseJsonSafe = (text) => {
    if (!text || typeof text !== 'string') return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
};

const toAbs = (href, base) => {
    if (!href) return null;
    try {
        return new URL(href, base).href;
    } catch {
        return null;
    }
};

const sleep = (ms) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

const getCurrencyCode = (raw) => {
    if (!raw) return null;
    const text = String(raw).replace(/\u00A0/g, ' ');
    if (/\bR\s*[0-9]/.test(text) || text.includes('ZAR')) return 'ZAR';
    if (text.includes('₱') || text.includes('PHP')) return 'PHP';
    if (text.includes('$') || text.includes('USD')) return 'USD';
    if (text.includes('€') || text.includes('EUR')) return 'EUR';
    if (text.includes('£') || text.includes('GBP')) return 'GBP';
    return null;
};

const currencyFromSymbol = (symbol) => {
    const s = cleanText(symbol);
    if (!s) return null;
    if (s === 'R') return 'ZAR';
    if (s === '$') return 'USD';
    if (s === '€') return 'EUR';
    if (s === '£') return 'GBP';
    if (s === '₱') return 'PHP';
    return getCurrencyCode(s);
};

const getNumericString = (raw) => {
    if (!raw) return null;
    const normalized = String(raw).replace(/\u00A0/g, ' ');
    const match = normalized.match(/([0-9][0-9\s,]*(?:\.[0-9]+)?)/);
    if (!match) return null;
    const digits = match[1].replace(/\s+/g, '').replace(/,/g, '');
    return digits || null;
};

const getNumber = (raw) => {
    const value = getNumericString(raw);
    if (!value) return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
};

const parseZarMoney = (raw) => {
    if (!raw) return null;
    const normalized = String(raw).replace(/\u00A0/g, ' ');
    if (!/\d/.test(normalized)) return null;
    return getNumber(normalized);
};

const buildSearchPageUrl = (baseUrl, pageNo) => {
    if (pageNo <= 1) return baseUrl;
    const urlObj = new URL(baseUrl);
    urlObj.searchParams.set('page', String(pageNo));
    return urlObj.href;
};

const buildProxySessionId = (startIndex, pageNo) => `privateproperty_${startIndex}_${Math.ceil(pageNo / 2)}`;

const FILTER_PARAM_MAP = {
    minPrice: 'minPrice',
    maxPrice: 'maxPrice',
    minBedrooms: 'minBedrooms',
    maxBedrooms: 'maxBedrooms',
};

const applyFiltersToUrl = (url) => {
    const urlObj = new URL(url);
    const { minPrice, maxPrice, minBedrooms: mnBr, maxBedrooms: mxBr, propertyType: pType } = input;
    const filterVals = { minPrice, maxPrice, minBedrooms: mnBr, maxBedrooms: mxBr };
    for (const [key, paramName] of Object.entries(FILTER_PARAM_MAP)) {
        const val = Number(filterVals[key]);
        if (Number.isFinite(val) && val > 0) {
            urlObj.searchParams.set(paramName, String(val));
        }
    }
    if (pType && typeof pType === 'string' && pType.trim()) {
        urlObj.searchParams.set('propertyType', pType.trim());
    }
    return urlObj.href;
};

const hasNextPage = (html) => {
    if (!html) return false;
    const $ = cheerioLoad(html);
    return $('a[rel="next"], link[rel="next"]').length > 0;
};

const fetchHtml = async ({ url, cookieJar, referer, proxySessionId }) => {
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const proxyUrl = proxyConf ? await proxyConf.newUrl(proxySessionId) : undefined;
            const response = await gotScraping({
                url,
                cookieJar,
                proxyUrl,
                throwHttpErrors: false,
                retry: { limit: 0 },
                headers: {
                    'user-agent': USER_AGENT,
                    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'accept-language': 'en-ZA,en;q=0.9',
                    referer,
                },
            });

            if (response.statusCode >= 200 && response.statusCode < 300) {
                return response.body;
            }

            lastError = new Error(`HTTP ${response.statusCode}`);
        } catch (error) {
            lastError = error;
        }

        if (attempt < 3) {
            await sleep(750 * attempt);
        }
    }

    throw lastError;
};

const parseJsonLdObjects = (html) => {
    const $ = cheerioLoad(html);
    const out = [];

    $('script[type="application/ld+json"]').each((_, el) => {
        const raw = cleanText($(el).text());
        if (!raw) return;
        const json = parseJsonSafe(raw);
        if (!json) return;

        if (Array.isArray(json)) {
            for (const item of json) {
                if (item && typeof item === 'object') out.push(item);
            }
            return;
        }

        if (json && typeof json === 'object') out.push(json);
    });

    return out;
};

const extractResidenceJsonLd = (jsonLdObjects) => jsonLdObjects.find((obj) => obj?.['@type'] === 'Residence') || null;

const extractAdditionalProperties = (residenceJsonLd) => {
    const source = Array.isArray(residenceJsonLd?.additionalProperty) ? residenceJsonLd.additionalProperty : [];
    const map = new Map();

    for (const prop of source) {
        const key = cleanText(prop?.name)?.toLowerCase();
        if (!key) continue;
        map.set(key, prop?.value);
    }

    return map;
};

const getAdditionalNumber = (map, keys) => {
    for (const key of keys) {
        const value = map.get(key.toLowerCase());
        const num = getNumber(value);
        if (num !== null) return num;
    }
    return null;
};

const parseLocationFromAddress = (address) => {
    if (!address || typeof address !== 'object') return null;
    const locality = cleanText(address.addressLocality);
    const region = cleanText(address.addressRegion);
    const parts = [locality, region].filter(Boolean);
    return parts.length ? parts.join(', ') : null;
};

const normalizePropertyType = (raw) => {
    const text = cleanText(raw);
    if (!text) return null;
    return cleanText(text.replace(/^\d+(?:\.\d+)?\s+Bedroom\s+/i, ''));
};

const extractListingIdFromUrl = (url) => {
    if (!url) return null;
    return url.match(/\/(T\d{6,})/i)?.[1] || null;
};

const parseServerVariables = (html) => {
    if (!html || !html.includes('window[') || !html.includes('JSON.parse')) return null;

    const $ = cheerioLoad(html);
    const scripts = $('script')
        .map((_, el) => $(el).html() || '')
        .get()
        .filter((code) => code.includes('window[') && code.includes('JSON.parse'));

    if (!scripts.length) return null;

    const context = { window: {}, JSON };
    vm.createContext(context);

    for (const code of scripts) {
        try {
            vm.runInContext(code, context, { timeout: 2000 });
            if (context.window?.serverVariables) {
                return context.window.serverVariables;
            }
        } catch {
            // Ignore scripts that are not data bootstrap scripts
        }
    }

    return context.window?.serverVariables || null;
};

const parseSrcSetFirstUrl = (srcSet) => {
    const cleaned = cleanText(srcSet);
    if (!cleaned) return null;
    const first = cleaned.split(',')[0]?.trim();
    if (!first) return null;
    const url = first.split(' ')[0]?.trim();
    return cleanText(url);
};

const normalizeGalleryImages = (galleryPhotos) => {
    if (!Array.isArray(galleryPhotos)) return [];
    const urls = [];

    for (const photo of galleryPhotos) {
        const direct = cleanText(photo?.mediumUrl);
        const fromSet = parseSrcSetFirstUrl(photo?.srcSet);
        const resolved = direct || fromSet;
        if (resolved) urls.push(resolved);
    }

    return [...new Set(urls)];
};

const normalizeFloorPlans = (floorPlans) => {
    if (!Array.isArray(floorPlans)) return [];
    const urls = [];

    for (const plan of floorPlans) {
        if (typeof plan === 'string') {
            const cleaned = cleanText(plan);
            if (cleaned) urls.push(cleaned);
            continue;
        }

        if (!plan || typeof plan !== 'object') continue;

        const candidate =
            cleanText(plan.url) ||
            cleanText(plan.fileUrl) ||
            cleanText(plan.imageUrl) ||
            cleanText(plan.downloadUrl) ||
            cleanText(plan.mediumUrl) ||
            parseSrcSetFirstUrl(plan.srcSet);

        if (candidate) urls.push(candidate);
    }

    return [...new Set(urls)];
};

const normalizeMapCoordinates = (coords) => {
    if (!coords || typeof coords !== 'object') return null;
    const lat = Number(coords.lat);
    const lng = Number(coords.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    return {
        lat,
        lng,
    };
};

const normalizeContactDetails = (contacts) => {
    if (!Array.isArray(contacts)) return [];

    return contacts
        .map((contact) =>
            compact({
                name: cleanText(contact?.name),
                contact_type: cleanText(contact?.contactType),
                contact_numbers: Array.isArray(contact?.contactNumbers)
                    ? contact.contactNumbers.map((n) => cleanText(n)).filter(Boolean)
                    : undefined,
                image: cleanText(contact?.image),
                contact_id: Number.isFinite(Number(contact?.contactId)) ? Number(contact.contactId) : undefined,
                ffc_number: cleanText(contact?.ffcNumber),
                agent_page_url: cleanText(contact?.agentPageUrl),
            }),
        )
        .filter(Boolean);
};

const normalizeAgency = (agencyInfo) => {
    if (!agencyInfo || typeof agencyInfo !== 'object') return null;

    return compact({
        name: cleanText(agencyInfo.agencyName),
        page_url: cleanText(agencyInfo.agencyPageUrl),
        logo: cleanText(agencyInfo.agencyLogo),
        brand_color: cleanText(agencyInfo.brandColor),
        ppra_text: cleanText(agencyInfo.ppraText),
    });
};

const normalizeCalculator = (calculatorModel) => {
    if (!calculatorModel || typeof calculatorModel !== 'object') return null;

    return compact({
        purchase_price: Number.isFinite(Number(calculatorModel.purchasePrice))
            ? Number(calculatorModel.purchasePrice)
            : undefined,
        deposit: Number.isFinite(Number(calculatorModel.deposit)) ? Number(calculatorModel.deposit) : undefined,
        interest_rate: Number.isFinite(Number(calculatorModel.interestRate))
            ? Number(calculatorModel.interestRate)
            : undefined,
        term_years: Number.isFinite(Number(calculatorModel.term)) ? Number(calculatorModel.term) : undefined,
        affordability_calculator_link: cleanText(calculatorModel.affordabilityCalculatorLink),
        branding: compact({
            brand_name: cleanText(calculatorModel.calculatorBrandingModel?.brandName),
            logo_url: cleanText(calculatorModel.calculatorBrandingModel?.logoUrl),
            logo_link_url: cleanText(calculatorModel.calculatorBrandingModel?.logoLinkUrl),
            instrumenting_targeting_name: cleanText(
                calculatorModel.calculatorBrandingModel?.instrumentingTargetingName,
            ),
        }),
    });
};

const formatPriceDisplayFromBundle = (priceDisplay) => {
    if (!priceDisplay || typeof priceDisplay !== 'object') return null;

    const symbol = cleanText(priceDisplay.currencySymbol);
    const numberPart = cleanText(priceDisplay.price);

    if (symbol && numberPart) return `${symbol} ${numberPart}`;
    return numberPart || symbol || null;
};

const extractDetailDataFromServerVariables = ({ html, pageUrl, seedListing }) => {
    const serverVariables = parseServerVariables(html);
    if (!serverVariables || serverVariables.bundleName !== 'listing-details') return {};

    const { bundleParams } = serverVariables;
    if (!bundleParams || typeof bundleParams !== 'object') return {};

    const jsonLdObjects = parseJsonLdObjects(html);
    const residence = extractResidenceJsonLd(jsonLdObjects);
    const additionalMap = extractAdditionalProperties(residence);

    const bedrooms = getAdditionalNumber(additionalMap, ['Bedrooms']);
    const bathrooms = getAdditionalNumber(additionalMap, ['Bathrooms']);
    const parkingSpaces = getAdditionalNumber(additionalMap, ['Parking spaces', 'Parking']);
    const garages = getAdditionalNumber(additionalMap, ['Garages']);

    const jsonLdAddress = residence?.address;
    const locationFromJsonLd = parseLocationFromAddress(jsonLdAddress);

    const galleryImages = normalizeGalleryImages(bundleParams.galleryPhotos);
    const mainImage = galleryImages[0] || null;

    const priceDisplay = formatPriceDisplayFromBundle(bundleParams.priceDisplay);
    const priceFromBundle = Number(bundleParams.priceDisplay?.purchasePrice);
    const price = Number.isFinite(priceFromBundle) ? priceFromBundle : getNumber(priceDisplay);
    const currency = currencyFromSymbol(bundleParams.priceDisplay?.currencySymbol) || getCurrencyCode(priceDisplay);

    const listingRef = cleanText(bundleParams.portalRef) || seedListing?.listing_id || extractListingIdFromUrl(pageUrl);

    const out = {
        listing_id: listingRef,
        listing_number: listingRef,
        listing_numeric_id: Number.isFinite(Number(bundleParams.listingId)) ? Number(bundleParams.listingId) : null,

        title: cleanText(bundleParams.title),
        property_type: normalizePropertyType(bundleParams.propertyType),

        price,
        price_display: priceDisplay,
        currency,

        bedrooms,
        bathrooms,
        parking_spaces: parkingSpaces,
        garages,

        location: locationFromJsonLd || cleanText(bundleParams.suburbName),
        address: cleanText(jsonLdAddress?.streetAddress),

        main_image: mainImage,
        gallery_images: galleryImages,
        floor_plans: normalizeFloorPlans(bundleParams.floorPlans),
        map_coordinates: normalizeMapCoordinates(bundleParams.mapCoOrdinates),

        video_tour_url: cleanText(bundleParams.videoTourUrl),
        virtual_tour_url: cleanText(bundleParams.virtualTourUrl),

        contacts: normalizeContactDetails(bundleParams.contactDetails),
        agency: normalizeAgency(bundleParams.agencyInfo),
        calculator: normalizeCalculator(bundleParams.calculatorModel),
        quality_score_info: bundleParams.qualityScoreInfo,
        back_link_url: cleanText(bundleParams.backLinkUrl),

        fetched_via: 'server_variables_bundle_params',
    };

    return compact(out) || {};
};

const extractListingDetailsFromHtmlFallback = ({ html, pageUrl }) => {
    const $ = cheerioLoad(html);

    const title = cleanText($('.listing-details__title').first().text());
    const priceDisplay = cleanText($('.listing-price-display__price').first().text());
    const currency = getCurrencyCode(priceDisplay);
    const price = getNumber(priceDisplay);

    const addressRaw = cleanText($('.listing-details__address').first().text());
    const address = addressRaw && /contact\s+agent\s+for\s+street\s+address/i.test(addressRaw) ? undefined : addressRaw;

    const mainFeatures = {};
    $('.listing-details__main-feature').each((_, el) => {
        const node = $(el);
        const name = cleanText(node.attr('title'));
        const valueRaw = cleanText(node.clone().children().remove().end().text());
        const value = getNumber(valueRaw);
        if (!name || value === null) return;
        mainFeatures[name.toLowerCase().replace(/\s+/g, '_')] = value;
    });

    const parkingSpaces = typeof mainFeatures.parking_spaces === 'number' ? mainFeatures.parking_spaces : null;

    const descriptionHeadline = cleanText($('.listing-description__headline').first().text());
    const description = cleanText(
        $('.listing-description__text')
            .first()
            .find('p')
            .map((__, p) => cleanText($(p).text()))
            .get()
            .filter(Boolean)
            .join('\n'),
    );

    const propertyDetailsRaw = {};
    $('.property-details__list-item').each((_, el) => {
        const li = $(el);
        const name = cleanText(li.find('.property-details__name-value').clone().children().remove().end().text());
        const value = cleanText(li.find('.property-details__value').first().text());
        if (!name || !value) return;
        propertyDetailsRaw[name] = value;
    });

    const propertyFeaturesRaw = {};
    $('.property-features__list-item').each((_, el) => {
        const li = $(el);
        const name = cleanText(li.find('.property-features__name-value').clone().children().remove().end().text());
        const valueText = cleanText(li.find('.property-features__value').first().text());
        if (!name) return;
        if (valueText) {
            const maybeNumber = getNumber(valueText);
            propertyFeaturesRaw[name] = maybeNumber ?? valueText;
        } else {
            propertyFeaturesRaw[name] = true;
        }
    });

    const images = $('.media-container__images img.media-container__image')
        .map((_, img) => cleanText($(img).attr('src')))
        .get()
        .filter(Boolean);

    const mainImage = images[0] || null;

    const listingNumber = cleanText(propertyDetailsRaw['Listing number']);
    const propertyType = cleanText(propertyDetailsRaw['Property type']);

    const erfSizeDisplay = cleanText(propertyDetailsRaw['Erf size'] || propertyDetailsRaw['Stand size']);
    const landSizeDisplay = cleanText(propertyDetailsRaw['Land size'] || erfSizeDisplay);
    const floorSizeDisplay = cleanText(propertyDetailsRaw['Floor size']);
    const leviesDisplay = cleanText(propertyDetailsRaw.Levies);
    const ratesTaxesDisplay = cleanText(propertyDetailsRaw['Rates and taxes'] || propertyDetailsRaw['Rates & taxes']);

    const erfSizeSqm = getNumber(erfSizeDisplay);
    const landSizeSqm = getNumber(landSizeDisplay);
    const floorSizeSqm = getNumber(floorSizeDisplay);
    const levies = parseZarMoney(leviesDisplay);
    const ratesTaxes = parseZarMoney(ratesTaxesDisplay);

    return (
        compact({
            title,
            price,
            price_display: priceDisplay,
            currency,
            address,

            description_headline: descriptionHeadline,
            description,

            property_type: propertyType,
            listing_number: listingNumber,

            erf_size_sqm: erfSizeSqm,
            erf_size_display: erfSizeDisplay,
            land_size_sqm: landSizeSqm,
            land_size_display: landSizeDisplay,
            floor_size_sqm: floorSizeSqm,
            floor_size_display: floorSizeDisplay,

            parking_spaces: parkingSpaces,

            levies,
            levies_display: leviesDisplay,
            rates_taxes: ratesTaxes,
            rates_taxes_display: ratesTaxesDisplay,

            main_image: mainImage,
            gallery_images: images,

            main_features: mainFeatures,
            property_details: propertyDetailsRaw,
            property_features: propertyFeaturesRaw,

            url: pageUrl,
        }) || {}
    );
};

const extractListingsFromContent = ({ html, pageUrl, pageNo }) => {
    const $ = cheerioLoad(html);
    const items = [];

    $('script[type="application/ld+json"]').each((_, el) => {
        const script = $(el);
        const raw = cleanText(script.text());
        if (!raw) return;

        const json = parseJsonSafe(raw);
        if (!json || Array.isArray(json) || json['@type'] !== 'Residence') return;

        const anchor = script.closest('a');
        const href = anchor.attr('href');
        const urlFromHref = toAbs(href, pageUrl);
        const listingUrl = cleanText(json.url) || urlFromHref;
        if (!listingUrl || !/privateproperty\.co\.za\/for-sale\//i.test(listingUrl)) return;

        const listingId = extractListingIdFromUrl(listingUrl);

        const additionalMap = extractAdditionalProperties(json);
        const bedrooms = getAdditionalNumber(additionalMap, ['Bedrooms']);
        const bathrooms = getAdditionalNumber(additionalMap, ['Bathrooms']);
        const parkingSpaces = getAdditionalNumber(additionalMap, ['Parking spaces', 'Parking']);
        const garages = getAdditionalNumber(additionalMap, ['Garages']);

        const location = parseLocationFromAddress(json.address);
        const address = cleanText(json.address?.streetAddress);

        const photoRaw = Array.isArray(json.photo) ? json.photo : [];
        const galleryImages = photoRaw.map((p) => cleanText(p?.contentUrl)).filter(Boolean);

        const mainImage = galleryImages[0] || null;

        const titleFromCard =
            cleanText(anchor.attr('title')) ||
            cleanText(anchor.find('.featured-listing__title').first().text()) ||
            cleanText(anchor.find('[class*="title"]').first().text()) ||
            null;

        const priceDisplay =
            cleanText(anchor.find('.featured-listing__price').first().text()) ||
            cleanText(anchor.find('[class*="price"]').first().text()) ||
            null;

        const currency = getCurrencyCode(priceDisplay);
        const price = getNumber(priceDisplay);

        items.push(
            compact({
                listing_id: listingId,
                title: titleFromCard,
                price,
                price_display: priceDisplay,
                currency,
                bedrooms,
                bathrooms,
                parking_spaces: parkingSpaces,
                garages,
                location,
                address,
                main_image: mainImage,
                gallery_images: galleryImages,
                url: listingUrl,
                source_search_page: pageNo,
                source_search_url: pageUrl,
                fetched_via: 'search_jsonld',
            }),
        );
    });

    return items.filter(Boolean);
};

const matchesFilters = (item) => {
    const { minPrice, maxPrice, minBedrooms: mnBr, maxBedrooms: mxBr, propertyType: pType } = input;
    const val = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const price = val(item.price);
    const bedrooms = val(item.bedrooms);
    if (Number.isFinite(+minPrice) && +minPrice > 0 && price !== null && price < +minPrice) return false;
    if (Number.isFinite(+maxPrice) && +maxPrice > 0 && price !== null && price > +maxPrice) return false;
    if (Number.isFinite(+mnBr) && +mnBr > 0 && bedrooms !== null && bedrooms < +mnBr) return false;
    if (Number.isFinite(+mxBr) && +mxBr > 0 && bedrooms !== null && bedrooms > +mxBr) return false;
    if (pType && typeof pType === 'string' && pType.trim()) {
        const pt = item.property_type;
        if (pt && typeof pt === 'string' && pt.toLowerCase() !== pType.trim().toLowerCase()) return false;
    }
    return true;
};

const seenKeys = new Set();
let saved = 0;

const enrichWithDetails = async ({ listing, cookieJar, proxySessionId }) => {
    if (!listing?.url) return listing;

    let html;
    try {
        html = await fetchHtml({
            url: listing.url,
            cookieJar,
            referer: listing.source_search_url || listing.url,
            proxySessionId,
        });
    } catch (error) {
        log.debug(`Detail fetch failed for ${listing.url}: ${error.message}`);
        return listing;
    }

    if (typeof html !== 'string' || !html.includes('<html')) return listing;

    const serverData = extractDetailDataFromServerVariables({
        html,
        pageUrl: listing.url,
        seedListing: listing,
    });
    const fallbackData = extractListingDetailsFromHtmlFallback({ html, pageUrl: listing.url });

    const hasServerData = Object.keys(serverData).length > 0;
    const hasFallbackData = Object.keys(fallbackData).length > 0;

    let fetchedVia;
    if (hasServerData) {
        fetchedVia = hasFallbackData
            ? 'server_variables_bundle_params+html_fallback'
            : 'server_variables_bundle_params';
    } else {
        fetchedVia = hasFallbackData ? 'html_detail_fallback' : listing.fetched_via || 'search_jsonld';
    }

    return {
        ...listing,
        ...fallbackData,
        ...serverData,
        fetched_via: fetchedVia,
    };
};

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

try {
    for (let i = 0; i < initialUrls.length && saved < RESULTS_WANTED; i++) {
        const rawSearchUrl = initialUrls[i];
        const baseSearchUrl = applyFiltersToUrl(rawSearchUrl);
        const cookieJar = new CookieJar();

        log.info(`Processing search URL ${i + 1}/${initialUrls.length}: ${baseSearchUrl}`);

        for (let pageNo = 1; pageNo <= MAX_PAGES && saved < RESULTS_WANTED; pageNo++) {
            const pageUrl = buildSearchPageUrl(baseSearchUrl, pageNo);
            const proxySessionId = buildProxySessionId(i + 1, pageNo);

            let html;
            try {
                html = await fetchHtml({
                    url: pageUrl,
                    cookieJar,
                    referer: baseSearchUrl,
                    proxySessionId,
                });
            } catch (error) {
                log.warning(`Failed to fetch page ${pageNo} for ${baseSearchUrl}: ${error.message}`);
                break;
            }

            if (typeof html !== 'string' || !html.includes('<html')) {
                log.warning(`Invalid HTML response on page ${pageNo} for ${baseSearchUrl}`);
                break;
            }

            const pageItems = extractListingsFromContent({ html, pageUrl, pageNo });

            if (!pageItems.length) {
                log.info(`No listings on page ${pageNo} for ${baseSearchUrl}.`);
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
                if (COLLECT_DETAILS) {
                    toPush = await mapLimit(toPushBase, 3, async (listing, k) =>
                        enrichWithDetails({
                            listing,
                            cookieJar,
                            proxySessionId: `${proxySessionId}_d${k + 1}`,
                        }),
                    );
                }

                const compacted = toPush
                    .map((item) => compact(item))
                    .filter((item) => item && typeof item === 'object')
                    .filter((item) => matchesFilters(item));

                if (compacted.length) {
                    await Actor.pushData(compacted);
                    saved += compacted.length;
                    log.info(`Saved ${compacted.length} item(s) from page ${pageNo}. Total saved: ${saved}.`);
                } else {
                    log.info(`No non-empty items to save from page ${pageNo}.`);
                }
            } else {
                log.info(`Only duplicates found on page ${pageNo}.`);
            }

            if (saved >= RESULTS_WANTED) break;
            if (!hasNextPage(html)) break;
        }
    }

    log.info(`Finished. Saved ${saved} item(s).`);
} finally {
    await Actor.exit();
}
