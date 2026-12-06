# Retail Match

Retail Match takes one Amazon India product link and reports, for each platform that sells that kind of product, whether the same product is in stock, out of stock or not listed there.

## Products

**Source product**:
The Amazon India product variant that the shopper's link names.
_Avoid_: Amazon product, input product

**Linked variant**:
The exact colour, size or storage variant that a link's product id names.
_Avoid_: selected variant

**Shown variant**:
The variant Amazon actually displays at a link, which can be a sibling of the linked variant.
_Avoid_: rendered child, substitute

**Category**:
One of the four kinds of product the app checks: smartphone, television, sneakers, or T-shirt, polo or jersey.

**Platform**:
A store the app checks: Flipkart, Croma or Myntra. Each category is checked on two platforms.
_Avoid_: retailer, site, marketplace

**Listing**:
One product page on a platform.
_Avoid_: offer, result

**Duplicate listing**:
Another listing of the same product on the same platform, usually from another seller.

**Candidate**:
A listing that a search turned up and that might be the source product.

## Identity

**Model**:
The marketed name shoppers search for, such as Galaxy M36 5G or Court Vision Alta.
_Avoid_: SKU, product name

**Model code**:
A manufacturer's code for a model or style, such as M9166 or K-55S25BM2. It is evidence for the model, not the model itself.
_Avoid_: article number, part number, style code

**Key attributes**:
The facts that must also agree for a category: RAM and storage for smartphones, screen size for televisions, colour for sneakers and apparel.

**Main colour**:
The first colour of a colourway; the colours after it are accents.

**Colour family**:
A plain colour name, such as Off White or Red, that a platform may give instead of the brand's shade name.
_Avoid_: base colour, generic colour

**Match**:
A listing with the same brand, model, gender and key attributes as the source product.
_Avoid_: exact match, similar product

## Results

**Platform result**:
What the app reports for one platform: In stock, Out of stock, Not listed or Couldn't check.

**In stock**:
A match exists on the platform and can be bought now.

**Out of stock**:
A match exists on the platform but cannot be bought now.

**Not listed**:
The platform does not sell the source product, including when its only match is discontinued.
_Avoid_: not found, unavailable

**Couldn't check**:
The app could not tell whether the platform sells the source product, so it says so instead of guessing.
_Avoid_: error, unknown
