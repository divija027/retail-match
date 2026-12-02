# 0001. Require product-page evidence for exact matches

Search indexes return similar products, and AI models can rank an incorrect variant highly. This matters when a retailer-exclusive model differs by a few characters or a different memory or size option appears on the same listing.

We use an LLM to recover fields supported by page text and a ranker to order candidates. The matcher compares the source and retailer fields in code. A missing required field stays unresolved. A conflicting field rejects the listing.

All categories enter the same comparison pipeline. Existing category rules check fields such as TV screen size and phone memory. Other products can match by a checksum-validated GTIN or ISBN, or by the brand and full manufacturer model with consistent variant fields. An Amazon India search result tied to the same ASIN can identify an inaccessible source; matching and offer evidence still require the page.

An offer independently records item price, stock and evidence for the checked delivery PIN. Spidra reports the PIN Amazon applied. The boAt storefront reports price and stock for the selected variant. Early search results can seed retailer checks and remain provisional until the Amazon variant is verified.
