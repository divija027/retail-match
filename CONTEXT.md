# Retail Match

- **Source product** is the exact Amazon India variant the shopper links to.
- **Indexed source** is a search result targeting the source ASIN. It can identify the listing when the live page is unavailable. Price, stock and matching remain unverified.
- **Candidate** is a retailer page that might sell the source product.
- **Public model name** is the name shoppers can search for, such as Power Play NXT. The manufacturer SKU can identify a specific variant of that model.
- **Local product code** is a manufacturer's market-specific identifier, such as Casio's `D011`. It can identify the same watch across retailer model spellings.
- **Exact match** is a candidate with the same brand, full manufacturer model or style code, and the required category or variant attributes. For general products, a barcode or ISBN can establish identity when variant evidence agrees.
- **Offer** records an observed price and fees for the exact listing and variant.
- **Page price** is an Amazon product-page price shown when a watch has no live Amazon offer price. **MRP** is a separately labelled reference price. Neither contributes to delivered-price comparisons.
- **Stock** describes whether the checked item or size can be purchased.
- **Delivery eligibility** describes whether the retailer can deliver that item to the checked Indian PIN. The default is Mumbai `400001`.
- **No exact match found** indicates that the retailer searches completed without finding an exact match. Similar products can appear separately on Flipkart.
- **Couldn’t verify** indicates that the check finished with incomplete evidence. A known product link can still appear.
- **Model listed** is a link with evidence of the brand and public model. Variant, price and delivery can still be unverified.
