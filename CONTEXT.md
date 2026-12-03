# Retail Match

- **Source product** is the exact Amazon India variant the shopper links to.
- **Candidate** is a page from the first five India-localized web results or the first five results of the dedicated Flipkart search.
- **Public model name** is the name shoppers can search for, such as Power Play NXT. The manufacturer SKU can identify a specific variant of that model.
- **Local product code** is a manufacturer's market-specific identifier, such as Casio's `D011`. It can identify the same watch across retailer model spellings.
- **Exact match** is a candidate with the same brand, full manufacturer model or style code, and the required category or variant attributes. For general products, a barcode or ISBN can establish identity when variant evidence agrees.
- **Similar listing** is a candidate with price or stock evidence for a related model or variant from the same brand. The app shows these when it finds zero exact matches.
- **Offer** records an observed price and fees for the exact listing and variant.
- **Page price** is an Amazon product-page price shown when a watch has no live Amazon offer price. **MRP** is a separately labelled reference price. Neither contributes to delivered-price comparisons.
- **Stock** describes whether the checked item or size can be purchased.
- **Delivery eligibility** describes whether the retailer can deliver that item to the checked Indian PIN. The default is Mumbai `400001`.
