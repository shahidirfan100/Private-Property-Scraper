Private Property Scraper collects South African real-estate listings from PrivateProperty.co.za. Give it a search URL to collect the listings shown for those filters.

## Features

- **URL-accurate scraping** - Preserves your search URL path and query parameters, with optional filter inputs overriding matching price, bedroom, and type parameters
- **Detail enrichment** - Every listing is enriched with full description, property features, floor plans, image galleries, and agent contact information
- **Filter support** - Narrow results by price range, bedroom count, and property type
- **Automatic pagination** - Crawls multiple result pages to reach your desired collection size
- **Clean output** - Fields with no available value are omitted. No nulls or empty placeholders
- **Multiple URLs** - Scrape several locations, property types, or regions in a single run

## Use Cases

### Market Analysis

Track property supply, pricing trends, and listing composition across suburbs and regions. Compare bedroom counts, floor sizes, land sizes, levies, and rates to identify value opportunities.

### Investment Research

Build structured datasets of available properties with detailed specs and pricing. Evaluate affordability, compare suburbs, and monitor inventory changes over time.

### Lead Generation

Collect agent and agency contact details alongside property data for CRM enrichment, outreach campaigns, and referral workflows.

### Portfolio Monitoring

Schedule recurring runs and analyze new listings as they appear. Track price changes, new developments, and inventory shifts in target areas.

---

## Input Parameters

| Parameter            | Type    | Required | Default                   | Description                                                                                                    |
| -------------------- | ------- | -------- | ------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `startUrls`          | Array   | No       | South Africa for-sale URL | PrivateProperty search URLs to scrape. Defaults to `https://www.privateproperty.co.za/for-sale/south-africa/1` |
| `results_wanted`     | Integer | No       | `20`                      | Maximum number of listings to collect                                                                          |
| `max_pages`          | Integer | No       | `10`                      | Maximum search result pages to process per URL                                                                 |
| `minPrice`           | Integer | No       | `0`                       | Minimum property price in ZAR                                                                                  |
| `maxPrice`           | Integer | No       | `0`                       | Maximum property price in ZAR                                                                                  |
| `minBedrooms`        | Integer | No       | `0`                       | Minimum number of bedrooms                                                                                     |
| `maxBedrooms`        | Integer | No       | `0`                       | Maximum number of bedrooms (applied to collected listings)                                                     |
| `propertyType`       | String  | No       | `""`                      | Property type filter: House, Apartment, Townhouse, or Land (case-insensitive)                                  |
| `proxyConfiguration` | Object  | No       | Apify Proxy disabled      | Proxy configuration for reliable runs                                                                          |

---

## Output Data

Each dataset item includes only available fields:

| Field               | Type   | Description                          |
| ------------------- | ------ | ------------------------------------ |
| `listing_id`        | String | Listing reference ID                 |
| `title`             | String | Listing title                        |
| `property_type`     | String | Normalized property type             |
| `price`             | Number | Numeric listing price                |
| `price_display`     | String | Human-readable price                 |
| `currency`          | String | Currency code (ZAR)                  |
| `bedrooms`          | Number | Bedroom count                        |
| `bathrooms`         | Number | Bathroom count                       |
| `parking_spaces`    | Number | Parking spaces count                 |
| `garages`           | Number | Garage count                         |
| `location`          | String | Suburb and region                    |
| `address`           | String | Street address when available        |
| `description`       | String | Full property description            |
| `floor_size_sqm`    | Number | Floor size in square meters          |
| `land_size_sqm`     | Number | Land size in square meters           |
| `erf_size_sqm`      | Number | Erf size in square meters            |
| `levies`            | Number | Monthly levies in ZAR                |
| `rates_taxes`       | Number | Rates and taxes in ZAR               |
| `main_image`        | String | Primary image URL                    |
| `gallery_images`    | Array  | Gallery image URLs                   |
| `floor_plans`       | Array  | Floor plan image URLs                |
| `map_coordinates`   | Object | Latitude and longitude               |
| `video_tour_url`    | String | Video tour URL                       |
| `virtual_tour_url`  | String | Virtual tour URL                     |
| `contacts`          | Array  | Agent contact records                |
| `agency`            | Object | Agency details                       |
| `url`               | String | Listing page URL                     |
| `source_search_url` | String | Search URL that produced the listing |

---

## Usage Examples

### Basic Run

Start with a single search URL and default settings:

```json
{
    "startUrls": [{ "url": "https://www.privateproperty.co.za/for-sale/south-africa/1" }],
    "results_wanted": 20
}
```

### Location-Specific Search

Use an exact suburb URL with filters:

```json
{
    "startUrls": [{ "url": "https://www.privateproperty.co.za/for-sale/gauteng/east-rand/boksburg/impala-park/1620" }],
    "results_wanted": 30,
    "minBedrooms": 2,
    "maxPrice": 2000000
}
```

### Filtered Multi-URL Run

Scrape several areas with price and bedroom filters:

```json
{
    "startUrls": [
        { "url": "https://www.privateproperty.co.za/for-sale/gauteng/east-rand/boksburg/impala-park/1620" },
        { "url": "https://www.privateproperty.co.za/for-sale/gauteng/east-rand/boksburg/1" }
    ],
    "results_wanted": 100,
    "minBedrooms": 3,
    "maxPrice": 3000000,
    "proxyConfiguration": {
        "useApifyProxy": true,
        "apifyProxyGroups": ["RESIDENTIAL"]
    }
}
```

---

## Sample Output

```json
{
    "listing_id": "T5242094",
    "title": "2 Bedroom Apartment",
    "property_type": "Apartment",
    "price": 520000,
    "price_display": "R 520 000",
    "currency": "ZAR",
    "bedrooms": 2,
    "bathrooms": 1,
    "parking_spaces": 1,
    "location": "Impala Park, Boksburg, Gauteng",
    "address": "10 SS IMPALA LAKE, 49 Northrop Road",
    "description": "2-bedroom apartment in secure complex...",
    "main_image": "https://images.pp.co.za/listing/11418395/1U5tdSh1dAAscdYVLZq6z2/600/450/contain/jpegorpng",
    "gallery_images": ["https://images.pp.co.za/listing/11418395/1U5tdSh1dAAscdYVLZq6z2/600/450/contain/jpegorpng"],
    "map_coordinates": {
        "lat": -26.160592,
        "lng": 28.276122
    },
    "contacts": [
        {
            "name": "Schalk Bezuidenhout",
            "contact_type": "agent"
        }
    ],
    "url": "https://www.privateproperty.co.za/for-sale/gauteng/east-rand/boksburg/impala-park/10-ss-impala-lake/49-northrop-road/T5242094",
    "source_search_url": "https://www.privateproperty.co.za/for-sale/gauteng/east-rand/boksburg/impala-park/1620"
}
```

---

## Tips for Best Results

### Use Exact URLs

Copy search URLs directly from PrivateProperty.co.za after applying your desired location and property type filters. The actor preserves the full URL path and location reference codes.

### Start Small

Begin with `results_wanted: 20` to verify your search URL and filters return the expected properties. Increase for production runs after validation.

### Apply Filters

Use the `minPrice`, `maxPrice`, `minBedrooms`, and `propertyType` inputs to narrow results when your URL covers a broad area. These map to the site's filter parameters and are also checked on each listing. `maxBedrooms` is checked on collected listings because the site has no maximum-bedroom filter. If filters match no listings, the run finishes with an empty dataset; invalid URLs or failed start URLs exit with an error.

### Proxy for Reliability

Enable Apify Proxy with residential groups for large or frequent runs. This reduces the chance of rate limiting or blocking.

---

## Integrations

Connect your dataset with:

- **Google Sheets** - Reporting and trend tracking
- **Airtable** - Searchable listing databases
- **Make** - Automated workflows
- **Zapier** - Trigger downstream automations
- **Webhooks** - Push data into your own systems

### Export Formats

- **JSON** - API and engineering workflows
- **CSV** - Spreadsheet analysis
- **Excel** - Business reporting

---

## Frequently Asked Questions

### How does the actor handle my search URL?

The actor keeps your URL path and existing query parameters, overrides filter query parameters only when you set filter inputs, and paginates with `page=N` as supported by PrivateProperty.

### Can I scrape properties in a specific suburb?

Yes. Paste the exact search URL from PrivateProperty for that suburb. The actor will only return properties matching that location.

### Can I combine location filters with price or bedroom filters?

Yes. Set the location via your URL and add `minPrice`, `maxPrice`, `minBedrooms`, `maxBedrooms`, or other numeric filters. Both are applied together.

### Why does a property have missing fields?

Some listings do not publish every detail. The actor omits unavailable values. Listing page enrichment is enabled by default for maximum data.

### Can I run this on a schedule?

Yes. Schedule recurring runs in the Apify Console. The output dataset can be exported, integrated, or processed automatically.

### Can I scrape multiple areas at once?

Yes. Add multiple URLs in the `startUrls` array. The actor processes each URL sequentially until the result limit is reached.

---

## Related Actors

- [Propertyfinder Scraper](https://apify.com/shahidirfan/Propertyfinder-Scraper) - Collect public property listings from Property Finder

## Support

For issues or feature requests, use the actor issue tracker in your Apify workspace.

---

## Legal Notice

Use this actor responsibly. Ensure your use complies with PrivateProperty's terms of service and applicable data protection laws.
