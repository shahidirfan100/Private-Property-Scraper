# PrivateProperty API Discovery and Contract

Last verified against the live site: 2026-12-24 (HTTP requests from local development IP, no proxy).

## Target

- Site: `https://www.privateproperty.co.za` (South African property listings, server-rendered HTML).
- Static frontend bundles are served from `https://helium.privateproperty.co.za/dist/`.
- Public search and listing pages require no login. First response sets cookie `live-za.phoenix.dv` (session stickiness).

## Selected API (primary)

HTML search pages + listing detail pages over a single impersonated HTTP client (`impit`, `browser: 'chrome'`):

1. Search page HTML: `script[type="application/ld+json"]` blocks with `@type: "Residence"` nested inside listing `<a>` anchors (20 per full page).
2. Detail page `window.serverVariables` (`bundleName === "listing-details"`) `bundleParams` + JSON-LD `Residence` for full enrichment, with HTML fallback selectors.
3. Search page `serverVariables` (`bundleName === "multi-search"`) is used only to confirm a valid empty-result search page when 0 `Residence` cards are present.

A public unauthenticated JSON search-results endpoint was not confirmed. JS chunks reference `/Portal/Search/GetAutocompleteLocations`, `/Portal/SearchV2/GetSuggestedLocations`, `/Portal/Search/SearchBoxSearch` (location/autocomplete/redirect helpers) and `/Portal/PropertyAlerts/CreateUserAlert`, not a replayable full-listing JSON feed. Server-rendered HTML already returns complete listing cards.

## Request contract (method, URL, params, headers, auth)

- Method: `GET`
- Start URL: user `startUrls` items (string or `{ "url": "..." }`). Non-empty invalid strings cause a non-zero failure rather than a silent fallback. If `startUrls` is omitted, default `https://www.privateproperty.co.za/for-sale/south-africa/1` (matches schema `default` and `prefill`).
- Filter query parameters (verified from site filter serializer module `9503` and property type map module `8120`, then confirmed with live HTTP 200 responses):

| Input field         | Query param | Values / mapping                                                                                                                                                   |
| ------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `minPrice` (> 0)    | `fp`        | Integer ZAR, e.g. `fp=1000000`                                                                                                                                     |
| `maxPrice` (> 0)    | `tp`        | Integer ZAR, e.g. `tp=2000000`                                                                                                                                     |
| `minBedrooms` (> 0) | `bd`        | Integer minimum bedrooms, e.g. `bd=3`                                                                                                                              |
| `propertyType`      | `pt`        | `House` -> `House`, `Apartment` -> `ApartmentFlat`, `Townhouse` -> `TownHouseCluster`, `Land` -> `VacantLandPlot` (case-insensitive; raw `pt` values pass through) |
| `maxBedrooms` (> 0) | (none)      | Site has no `maxBedrooms` parameter; enforced client-side in `matchesFilters`                                                                                      |

- Existing URL query parameters (including user-supplied `pt`, `fp`, `tp`, `bd`, `sorttype`, `sortorder`) are preserved unless overridden by a non-zero/non-empty input filter field.
- Headers: impit-generated Chrome profile headers only, plus `referer` (`baseSearchUrl` on search pages and detail fetches). Do not set manual `user-agent`, `accept`, `accept-language`, or `sec-ch-ua*`.
- Auth: none.
- Cookies: `tough-cookie` v6 `CookieJar` per `Impit` instance (impit does not store cookies unless `cookieJar` is passed).
- Client instances: one `Impit` per session key (`new Impit({ browser: 'chrome', timeout: 30000, cookieJar, proxyUrl? })`), cached in a bounded `Map` (max 50 entries). `proxyConf.newUrl()` is called once per new session key so all requests in that session share one proxy exit IP and cookie jar.
- Proxy selection: `Actor.createProxyConfiguration(proxyConfiguration)` used when `(Actor.isAtHome() && proxyConfiguration.useApifyProxy)` or custom `proxyUrls` are non-empty. Schema default is `{ "useApifyProxy": false }`.
- Timeouts: 30,000 ms per request via impit `timeout` (client and per-request).
- Retry budget:
    - Search pages: 3 attempts max.
    - Detail enrichment: 2 attempts max, concurrency 3 (`mapLimit`); detail failure keeps search-card fields and logs partial count for the page.
    - Retry only: thrown network/timeout/transport errors, HTTP 429, HTTP 5xx, non-HTML/missing `<html` 200 body, or error/challenge `<title>` (`Unknown Error`, `Just a moment`, `Access Denied`, etc.).
    - Never retry: HTTP 4xx other than 429 (`403` and `404` throw on attempt 1), non-HTML `content-type` on 200, invalid input URLs.
    - Delay: `Retry-After` header (seconds or HTTP date) capped at 10,000 ms when present; otherwise exponential backoff `800 * 2^(attempt-1)` + 0-399 ms jitter, capped at 10,000 ms. Retries rotate session key (`<sessionKey>_r<attempt>`).
- Batch push: `Actor.pushData(compacted)` per search page after filtering and deduplication by `listing_id || url`.

## Response shape (field list + one redacted sample)

Search page (`200`, `text/html`, about 190-205 KB):

- 20 `script[type="application/ld+json"]` objects with `@type: "Residence"` (plus `BreadcrumbList` and `Event` scripts that are skipped). Fields per object: `url`, `address` (`streetAddress`, `addressLocality`, `addressRegion`), `additionalProperty` (`Bedrooms`, `Bathrooms`, `Parking spaces`, `Garages`), `photo` (`contentUrl`).
- `a[rel="next"]` / `link[rel="next"]` present when another page exists. `?page=2` returns 20 items with 0 URL overlap with page 1.
- `serverVariables` (`bundleName: "multi-search"`) is inside obfuscated scripts (`window["server" + "Variables"] = JSON.parse(...)`, no literal `window[` token). `bundleParams.filters.saleResidentialSearchCriteria` reflects parsed `minPrice`, `maxPrice`, `minBedrooms`, `subCategories`, `page`.

Detail page (`200`, `text/html`):

- `serverVariables.bundleName === "listing-details"`, `bundleParams` keys include: `title`, `propertyType` (`"2 Bedroom Townhouse"`, `"3.5 ha Land"`, `"2 070 m² Land"`, `"2 Bedroom Apartment"`), `suburbName`, `priceDisplay` (`{ price, currencySymbol, purchasePrice, isPriceDisplayedAsNumber }`), `galleryPhotos`, `floorPlans`, `mapCoOrdinates` (`{ lat, lng }`, present only when agent exposes map pin, ~4/20 in one sample), `videoTourUrl`, `virtualTourUrl`, `contactDetails`, `agencyInfo`, `listingId`, `portalRef`, `calculatorModel`, `qualityScoreInfo`, `backLinkUrl`.
- JSON-LD `Residence` supplies `additionalProperty` bedroom/bathroom/parking/garage numbers and `address`.

Sample dataset item (from local run on `impala-park/1620`, abridged to key fields):

```json
{
    "listing_id": "T5683824",
    "title": "3 Bedroom House in Impala Park",
    "property_type": "House",
    "price": 1450000,
    "price_display": "R 1 450 000",
    "currency": "ZAR",
    "bedrooms": 3,
    "bathrooms": 2,
    "parking_spaces": 4,
    "location": "Impala Park, Boksburg, Gauteng",
    "url": "https://www.privateproperty.co.za/for-sale/gauteng/east-rand/boksburg/impala-park/3-roman-rd/T5683824",
    "fetched_via": "server_variables_bundle_params+html_fallback"
}
```

## Pagination

- URL form: `<baseSearchUrl>?page=N` (`searchParams.set('page', String(N))` for `pageNo > 1`; page 1 uses `baseSearchUrl` unchanged).
- Stops when any of these occurs:
    - `saved >= results_wanted` or `pageNo > max_pages`.
    - `hasNextPage(html)` is false (`a[rel="next"], link[rel="next"]` absent).
    - HTTP 404 on `pageNo > 1` (verified: out-of-range `?page=9999` returns HTTP 404 title `404`; treated as end of pagination, not an error).
    - HTTP 200 with 0 `Residence` items and `serverVariables.bundleName === "multi-search"` (verified legitimate zero-match filter: `?fp=9123456&tp=9123457` returns HTTP 200 with normal title `Property for sale in South Africa | Private Property` and `minPrice: 9123456` in `serverVariables`). Run exits 0 even if `saved === 0` as long as at least one search page returned valid HTTP 200.

## Field mapping -> dataset fields

- `listing_id` / `listing_number`: `bundleParams.portalRef` -> URL `/T\d{6,}` -> search card `listing_id`; `listing_numeric_id`: `bundleParams.listingId`.
- `title`: `bundleParams.title` -> HTML `.listing-details__title` -> card title.
- `property_type`: `normalizePropertyType(bundleParams.propertyType)` (strips leading `N Bedroom ` and `N.N ha ` / `N 000 m² ` prefixes) -> HTML `Property type` -> normalized filter check.
- `price` / `price_display` / `currency`: `bundleParams.priceDisplay` (`purchasePrice` only when non-null and finite, otherwise `getNumber(priceDisplay)`; never coerces `null` to `0`; symbol prepended only when `price` contains digits) -> HTML `.listing-price-display__price` -> card price.
- `bedrooms`, `bathrooms`, `parking_spaces`, `garages`: JSON-LD `additionalProperty` (`Bedrooms`, `Bathrooms`, `Parking spaces`/`Parking`, `Garages`), search-card JSON-LD as seed fallback. HTML `parking_spaces` from `.listing-details__main-feature[title]`.
- `location`: JSON-LD `address.addressLocality, addressRegion` -> `bundleParams.suburbName`. `address`: `address.streetAddress` -> `.listing-details__address` (unless agent-hide text).
- `main_image`, `gallery_images`, `floor_plans`: `bundleParams.galleryPhotos` (`mediumUrl` or first `srcSet` URL, deduped) and `floorPlans`; HTML fallback for gallery.
- `map_coordinates`: `bundleParams.mapCoOrdinates` (`lat`/`lng` finite numbers).
- `description`, `description_headline`, `main_features`, `property_details`, `property_features`, `erf_size_sqm`/`erf_size_display`, `land_size_sqm`/`land_size_display`, `floor_size_sqm`/`floor_size_display`, `levies`/`levies_display`, `rates_taxes`/`rates_taxes_display`: HTML fallback selectors on detail page.
- `contacts`, `agency`, `calculator`, `quality_score_info`, `back_link_url`, `video_tour_url`, `virtual_tour_url`: from `bundleParams` (compact-omitted when empty).
- `source_search_url`, `source_search_page`: from originating search page. `fetched_via`: `server_variables_bundle_params+html_fallback` (or fallback marker / `search_jsonld` on partial detail).

## Profile matrix (tested 2026-12-24, direct local IP, no proxy)

| #   | Client / profile                                                      | Headers                                                  | Result on `/for-sale/south-africa/1`                                     | Decision                        |
| --- | --------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------- |
| 1   | `impit` `browser: 'chrome'` (one shared instance)                     | impit defaults only                                      | HTTP 200, 20 `Residence` items, session cookie set                       | Winner (primary)                |
| 2   | `impit` `browser: 'chrome'` + `cookieJar`                             | impit defaults + `referer` on subsequent/detail requests | HTTP 200, 20 `Residence` items; cookie sent on next request              | Winner (used in code)           |
| 3   | `impit` `browser: 'firefox'`                                          | impit defaults only                                      | HTTP 200, 20 `Residence` items                                           | Passing alternative, not needed |
| 4   | `got-scraping` + manual Chrome/136 `user-agent`/`accept` (old client) | Manual UA + accept + accept-language                     | HTTP 200 locally (20 cards), but stale manual fingerprint and no timeout | Replaced                        |

Matrix note: rows 1-3 passed on direct local IP. Cloud Apify datacenter IP without proxy is tested separately in QA runs; proxy outcome depends on group and target policy.

## Rejected candidates (and why)

- Old filter params `minPrice`, `maxPrice`, `minBedrooms`, `maxBedrooms`, `propertyType` query strings: live test `?minPrice=1000000&maxPrice=2000000&propertyType=House&minBedrooms=3` returned HTTP 200 with 20/20 URL overlap with unfiltered page 1 and prices outside range (`R 699 000` with `minPrice=1000000`).
- Lowercase `minprice`/`maxprice`: also ignored (`R 699 000` item present).
- `maxBedrooms` query param: site filter serializer never emits it; client-side `matchesFilters` enforces it.
- Top-level `crawlee@^3` dependency alongside `apify@^4`: crashes in `Actor.init()` with `Detected incompatible Crawlee version used by the SDK. User installed 3.18.4 but the SDK uses 4.0.2`. Removed because `src/` never imported `crawlee`.
- Root `INPUT.json` in repo/Docker image alongside `apify@4`: `Actor.getInput()` throws `ActorInputError('MULTIPLE_FILES')` when both KV store input and cwd `INPUT.json` exist (cwd check also runs in cloud containers). Root `INPUT.json` deleted, `/INPUT` and `/INPUT.json` added to `.dockerignore`.
- Browser automation (Playwright): not needed; SSR HTML and bootstrap parse in milliseconds over direct HTTP.

## Single points of failure and flow

Numbered flow per start URL:

1. Input normalization and URL parse (`applyFiltersToUrl`) -> produces `baseSearchUrl` with `fp`/`tp`/`bd`/`pt`. Single point of failure: non-http(s) or unparsable URLs (now caught and rejected with clear error).
2. Search page fetch (`fetchHtml` -> impit session client) -> `text/html` body with `serverVariables` `multi-search`. Single points of failure: target IP/proxy block (`403` not retried), target 500 on nonexistent area or extreme numeric params (e.g. `?fp=999999999999` returned HTTP 500), 30s timeout budget exhaustion.
3. Card extraction (`extractListingsFromContent` on JSON-LD `Residence`) -> 20 card seeds. Single point of failure: site dropping `Residence` JSON-LD from cards (mitigated only by logging missing search bootstrap warning; no silent fallback that invents URLs).
4. Detail enrichment (`fetchHtml` 2 attempts, concurrency 3, `extractDetailDataFromServerVariables` + HTML fallback) -> enriched item. Single point of failure: detail parse drift on `bundleParams`; mitigated by HTML fallback and keeping search-card seed fields on failure (never drops a listing solely for detail failure unless filters reject its known fields).
5. `matchesFilters` (price, min/max bedrooms, canonical property type) -> `Actor.pushData` batch.

## Failure log (append-only: date, symptom, cause, fix)

- 2026-12-24 | Cloud runs would fail at `Actor.getInput()` with `MULTIPLE_FILES`, or `NOT_FOUND` on omitted input | `apify@4` `getInput()` checks cwd `INPUT.json` in addition to KV store (root `INPUT.json` was committed and copied into Docker image), and throws `NOT_FOUND` instead of returning null | Deleted root `INPUT.json`, added `/INPUT` and `/INPUT.json` to `.dockerignore`, local input only in `storage/key_value_stores/default/INPUT.json`, catch `error.code === 'NOT_FOUND'` in `src/main.js`. Check: unit + local `no_input_file_fallback` run exit 0.
- 2026-12-24 | Bumping `apify` to `^4.0.0` crashed every run inside `Actor.init()` | Top-level `crawlee@3.18.4` conflicted with SDK's internal `@crawlee/core@4.0.2` (`checkCrawleeVersion`), despite `crawlee` never imported in `src/` | Removed unused `crawlee`, `header-generator` (also unused), and `got-scraping` (replaced by `impit`). Check: `Actor.init()` and smoke runs pass.
- 2026-12-24 | Errors produced `SUCCEEDED` runs with empty dataset | `try { ... } finally { await Actor.exit(); }` called `Actor.exit()` with default exit code 0 on thrown errors (proven exit code 0 after `throw`), and page fetch errors were swallowed with `break` | Removed `finally` exit; top-level `try { await run(); await Actor.exit(); } catch { log.error; process.exitCode = 1 }`; throw when all start URLs fail and 0 search pages succeeded. Check: `invalid_url_string` and `bogus_url_http_500` local runs exit 1.
- 2026-12-24 | `minPrice`/`maxPrice`/`minBedrooms`/`maxBedrooms`/`propertyType` inputs ignored by site; filtered runs dropped most items or hit 0 after 10 pages | Wrong query parameter names; `propertyType` also mismatched because land `propertyType` strings look like `"2 070 m² Land"` and were not normalized | Map to verified `fp`, `tp`, `bd`, `pt` (`House`, `ApartmentFlat`, `TownHouseCluster`, `VacantLandPlot`); keep client-side `matchesFilters` with canonical `propertyType` comparison; keep `maxBedrooms` client-side only. Check: unit tests + live `filters_price_beds_house`, `filter_land`, `filter_apartment` runs.
- 2026-12-24 | Out-of-range page `?page=9999` (HTTP 404) and nonexistent location (`HTTP 500`) each retried 3 times with fixed sleeps; 4xx retried | `fetchHtml` retried all non-2xx statuses and had no request timeout | `impit` with 30s timeout; retry only 429/5xx/network/timeout/bad-body; no retry on 403/404; `Retry-After` honored (capped 10s); HTTP 404 on `pageNo > 1` treated as end of pagination. Check: `test/http.test.js` induced 429/403/404/500/timeout/malformed tests.
- 2026-12-24 | `parseServerVariables` returned `null` on search pages and empty-result pages could not be distinguished from broken markup | Filter required literal `window[` in raw script text, which is obfuscated (`window["server" + "Variables"]`) | Select scripts containing `JSON.parse`, execute in `vm` context (`{ window: {}, JSON }`, 2s timeout each), stop once `window.serverVariables` found. Check: unit test with obfuscated script + live `zero_match_legit` run.
- 2026-12-24 | Land listings lost `propertyType` filter match; space-grouped areas (`"2 070 m² Land"`) broke area stripping | `normalizePropertyType` only stripped `N Bedroom ` prefix; area regex did not allow thousands spaces | Area regex `/^\d[\d\s.,]*\s*(?:ha|m²|m2)\s+/i` + canonical `includes('land')` check. Check: unit tests for `"3.5 ha Land"`, `"2 070 m² Land"`, `"Residential Land"` and live `filter_land` 20/20 on page 1.
- 2026-12-24 | Potential POA listings priced at numeric `0` and `"R POA"` label | `Number(null)` is `0` and `Number.isFinite(0)` passed; `formatPriceDisplayFromBundle` prepended symbol to any non-empty string | Only use `purchasePrice` when not null/undefined/empty; prepend currency symbol only when `price` string contains a digit. Check: unit test `purchasePrice: null` + `price: 'POA'`.
- 2026-12-24 | `npm run lint` failed on `eslint.config.mjs`; 8 schema `prefill` fields (QA rule is 1) | `eslint.config.mjs` only disabled `import/no-default-export` while `import-x/no-default-export` also fired; every filter/control had `prefill` | Replaced with `eslint.config.js` (config path ignored), added explicit devDeps `eslint@^9.39.5` (v10 excluded by `@apify/eslint-config` peer `^9.19.0`) and `prettier@^3.10.3`, bumped `eslint-config-prettier@^10.2.0`; single `prefill` + identical `default` on `startUrls` with control `default`s preserved. Check: `npm run lint` 0 errors, `npx apify validate-schema` valid.

- 2026-12-24 | Cloud failure path hung until TIMED-OUT (300s) after logging error at 4s | In `catch` block, setting only `process.exitCode = 1` without `Actor.exit()` left SDK/storage handles open so Node event loop never drained on Apify Linux containers | Call `await Actor.exit({ exitCode: 1, statusMessage: error.message })` inside `catch` (not `finally`). Check: local `test/main.exit.test.js` exit 1 in ~4.6s; cloud build `1.0.3` HTTP 500 and HTTP 404 runs finish `FAILED` in 7s and 2s with descriptive `statusMessage`.

## QA verification (2026-12-24)

Deployed to private test actor `just_martin/private-property-scraper` (build tag `latest`) via `apify push`. Cloud runs used direct Apify datacenter IPs (`useApifyProxy` false default).

| Test                                                                              | Run ID              | Status    | Duration        | Dataset items                                 | Run ID dataset      |
| --------------------------------------------------------------------------------- | ------------------- | --------- | --------------- | --------------------------------------------- | ------------------- |
| Store prefill health-test input                                                   | `bL5s5E2IHhtNg2ap2` | SUCCEEDED | 5 s (2 s actor) | 20 (20/20 detail-enriched)                    | `TWzB2GUCN9cjzcrCq` |
| Omitted input (`{}`, schema defaults)                                             | `LCvAjV3feJV8YFW1h` | SUCCEEDED | 7 s             | 20 (20/20 detail-enriched)                    | `2Uj0iCTOrnRbxTGCF` |
| Filters (`minPrice` 1M, `maxPrice` 2M, `propertyType` House, `results_wanted` 10) | `XwRdVnEGThff3AcHv` | SUCCEEDED | 4 s             | 10 (10/10 match all filters, detail-enriched) | `843E2AExhkToCwh6O` |

Local matrix: 14/14 input and edge expectations met (`storage/audit/local_matrix_results.json`); 5/5 repeated prefill runs returned 20 unique items in 4-8 s. Unit tests: 14/14 pass (`npm test`). Lint: 0 errors.

### Build 1.0.2 and 1.0.3 additional cloud runs (2026-12-24)

Build `1.0.3` is current on `latest`. Runs on build `1.0.2` exercised normal paths before the failure-exit fix in `1.0.3` (normal-path code unchanged between `1.0.2` and `1.0.3`).

| Build | Scenario                                                | Run ID              | Status                               | Run duration | Items                           | Warnings/errors in log                               |
| ----- | ------------------------------------------------------- | ------------------- | ------------------------------------ | ------------ | ------------------------------- | ---------------------------------------------------- |
| 1.0.2 | Prefill health test                                     | `xKXaeS2irN3gtpmG1` | SUCCEEDED                            | 4 s          | 20 unique, 20 detail-enriched   | 0                                                    |
| 1.0.2 | Empty input `{}` (schema defaults)                      | `xvfYA7JwS6fuZgnVR` | SUCCEEDED                            | 4 s          | 20 unique, 20 detail-enriched   | 0                                                    |
| 1.0.2 | Suburb filters (R800k-R2.5M, min 2 bedrooms)            | `pJvyFbBNzfuCFZxcs` | SUCCEEDED                            | 3 s          | 15 unique, 15/15 match filters  | 0                                                    |
| 1.0.2 | Multi-page 100 items across 5 pages                     | `8uQbtdiFWMUA1qhFM` | SUCCEEDED                            | 9 s          | 100 unique, 100 detail-enriched | 0                                                    |
| 1.0.2 | Multi-URL (results_wanted 30 total cap)                 | `Gg3Ohdk51e1bxVx0f` | SUCCEEDED                            | 5 s          | 30 unique, 30 detail-enriched   | 0                                                    |
| 1.0.2 | Tiny location Hotazel (results_wanted 100, 3 available) | `FN5M91oMeH3KsjScs` | SUCCEEDED                            | 7 s          | 3 (clean end of pagination)     | 0                                                    |
| 1.0.2 | Invalid URL string `not-a-valid-url`                    | (rejected pre-run)  | Not started (Apify input validation) | 0 s          | 0                               | Platform rejected invalid URL before container start |
| 1.0.3 | Prefill health test (final latest build)                | `0yzI4698OsekupnP6` | SUCCEEDED                            | 4 s          | 20                              | 0                                                    |
| 1.0.3 | Target HTTP 500 URL (final latest build)                | `p9SPNpeYQKpH1jBHV` | FAILED (expected)                    | 7 s          | 0                               | statusMessage names HTTP 500                         |
| 1.0.3 | Page 1 HTTP 404 URL (final latest build)                | `bGbZQ7NA6ojK1wMwE` | FAILED (expected)                    | 2 s          | 0                               | statusMessage names HTTP 404                         |
