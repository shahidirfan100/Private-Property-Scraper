import assert from 'node:assert/strict';
import test from 'node:test';

import {
    applyFiltersToUrl,
    extractDetailDataFromServerVariables,
    extractListingsFromContent,
    hasNextPage,
    matchesFilters,
    normalizePropertyType,
    parseServerVariables,
} from '../src/utils.js';

test('applyFiltersToUrl maps filters to real site query params', () => {
    const url = applyFiltersToUrl('https://www.privateproperty.co.za/for-sale/south-africa/1?sorttype=Price', {
        minPrice: 1000000,
        maxPrice: 2000000,
        minBedrooms: 3,
        maxBedrooms: 4,
        propertyType: 'Apartment',
    });
    const u = new URL(url);
    assert.equal(u.searchParams.get('fp'), '1000000');
    assert.equal(u.searchParams.get('tp'), '2000000');
    assert.equal(u.searchParams.get('bd'), '3');
    assert.equal(u.searchParams.get('pt'), 'ApartmentFlat');
    assert.equal(u.searchParams.get('maxBedrooms'), null);
    assert.equal(u.searchParams.get('minPrice'), null);
    assert.equal(u.searchParams.get('sorttype'), 'Price');
});

test('applyFiltersToUrl maps all documented property types and preserves URL filters', () => {
    const cases = [
        ['House', 'House'],
        ['townhouse', 'TownHouseCluster'],
        ['Land', 'VacantLandPlot'],
        ['vacantlandplot', 'VacantLandPlot'],
    ];
    for (const [inputType, expectedPt] of cases) {
        const u = new URL(
            applyFiltersToUrl('https://www.privateproperty.co.za/for-sale/gauteng/3?pt=House&fp=500000', {
                minPrice: 0,
                propertyType: inputType,
            }),
        );
        assert.equal(u.searchParams.get('pt'), expectedPt);
        assert.equal(u.searchParams.get('fp'), '500000');
    }
});

test('normalizePropertyType strips bedroom and land-area prefixes', () => {
    assert.equal(normalizePropertyType('2 Bedroom Apartment'), 'Apartment');
    assert.equal(normalizePropertyType('2 Bedroom Townhouse'), 'Townhouse');
    assert.equal(normalizePropertyType('3.5 ha Land'), 'Land');
    assert.equal(normalizePropertyType('800 m² Land'), 'Land');
    assert.equal(normalizePropertyType('2 070 m² Land'), 'Land');
    assert.equal(normalizePropertyType('Residential Land'), 'Residential Land');
    assert.equal(normalizePropertyType('House'), 'House');
});

test('matchesFilters enforces bounds and canonical propertyType', () => {
    assert.equal(
        matchesFilters(
            { price: 1500000, bedrooms: 3, property_type: 'Land' },
            { minPrice: 1000000, maxPrice: 2000000, propertyType: 'land' },
        ),
        true,
    );
    assert.equal(matchesFilters({ price: 500000, bedrooms: 3, property_type: 'Land' }, { minPrice: 1000000 }), false);
    assert.equal(matchesFilters({ price: 1500000, bedrooms: 5, property_type: 'Land' }, { maxBedrooms: 4 }), false);
    assert.equal(
        matchesFilters({ price: 1500000, bedrooms: 3, property_type: 'House' }, { propertyType: 'Land' }),
        false,
    );
    assert.equal(matchesFilters({ price: 1500000, bedrooms: 3 }, { propertyType: 'House' }), false);
    assert.equal(
        matchesFilters({ price: 1500000, bedrooms: 2, property_type: 'Apartment' }, { propertyType: 'Apartment' }),
        true,
    );
    assert.equal(
        matchesFilters({ price: 1500000, bedrooms: 0, property_type: 'Residential Land' }, { propertyType: 'Land' }),
        true,
    );
});

test('parseServerVariables reads obfuscated bootstrap scripts without literal window[', () => {
    const html = `<html><head><script>window["server" + "Variables"] = JSON.parse('{"bundleName":"multi-search","bundleParams":{"x":1}}');</script></head><body></body></html>`;
    const sv = parseServerVariables(html);
    assert.equal(sv.bundleName, 'multi-search');
    assert.equal(sv.bundleParams.x, 1);
    assert.equal(parseServerVariables('<html><body>hello</body></html>'), null);
});

test('detail extraction does not turn null purchasePrice into numeric 0', () => {
    const svJson = JSON.stringify({
        bundleName: 'listing-details',
        bundleParams: {
            portalRef: 'T1234567',
            propertyType: '3.5 ha Land',
            priceDisplay: { price: 'POA', currencySymbol: 'R', purchasePrice: null },
            listingId: 1234567,
        },
    });
    const html = `<html><head><script>window["server" + "Variables"] = JSON.parse(${JSON.stringify(svJson)});</script></head><body></body></html>`;
    const out = extractDetailDataFromServerVariables({
        html,
        pageUrl: 'https://www.privateproperty.co.za/for-sale/gauteng/land/T1234567',
        seedListing: { listing_id: 'T1234567' },
    });
    assert.equal(out.price, undefined);
    assert.equal(out.price_display, 'POA');
    assert.equal(out.property_type, 'Land');
});

test('search extraction reads Residence cards and next page link', () => {
    const ld = (id) =>
        JSON.stringify({
            '@type': 'Residence',
            url: `https://www.privateproperty.co.za/for-sale/gauteng/x/T${id}`,
            address: { addressLocality: 'Sandton', addressRegion: 'Gauteng' },
            additionalProperty: [{ name: 'Bedrooms', value: '3' }],
            photo: [{ contentUrl: 'https://images.pp.co.za/a.jpg' }],
        });
    const html = `<html><head><link rel="next" href="?page=2"></head><body>
        <a href="/for-sale/gauteng/x/T1234567" title="3 Bedroom House"><div class="featured-listing__price">R 1 500 000</div><script type="application/ld+json">${ld('1234567')}</script></a>
        <a href="/for-sale/gauteng/x/T1234568" title="3 Bedroom House"><div class="featured-listing__price">R 1 600 000</div><script type="application/ld+json">${ld('1234568')}</script></a>
    </body></html>`;
    const items = extractListingsFromContent({
        html,
        pageUrl: 'https://www.privateproperty.co.za/for-sale/south-africa/1',
        pageNo: 1,
    });
    assert.equal(items.length, 2);
    assert.equal(items[0].listing_id, 'T1234567');
    assert.equal(items[0].price, 1500000);
    assert.equal(items[0].bedrooms, 3);
    assert.equal(hasNextPage(html), true);
});
