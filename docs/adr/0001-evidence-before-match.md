# 0001. Require product-page evidence for exact matches

Search indexes return similar products, and AI models can rank an incorrect variant highly. This matters when a retailer-exclusive model differs by a few characters or a different memory or size option appears on the same listing.

We use an LLM to recover fields supported by page text and a ranker to order candidates. The matcher compares the source and retailer fields in code. A missing required field stays unresolved. A conflicting field rejects the listing.

An offer independently records the item price, stock and delivery evidence for Mumbai `400001`. Search snippets and generic delivery messages can help discovery. The purchase result needs evidence for the exact variant and PIN.
