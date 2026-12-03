# 0001. Require product-page evidence for exact matches

Search results can include similar products, accessories and different variants. The app builds a query from the Amazon product details, with optional LLM assistance. Firecrawl provides the first five web results for India and the first five results of a dedicated Flipkart search. Each search starts checking its distinct retailer listings as soon as it returns. Verified matches stream as they are found and stay visible if a search fails or the comparison times out.

The matcher compares the full manufacturer model or style code and required variant fields. It checks details such as TV screen size, phone memory and the selected size for fashion availability. A checksum-validated GTIN or ISBN can establish identity when variant evidence agrees. Missing or conflicting identity evidence leaves the listing out of the results.

Item price, stock and checked-PIN delivery are independent fields. Spidra reports the PIN Amazon applied. Storefronts can show stock or prices without confirming delivery. A product-page reference price or MRP does not enter delivered-price comparisons.
