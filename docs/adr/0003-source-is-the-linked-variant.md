---
status: accepted
---

# The source product is the linked variant, not the one Amazon shows

Amazon often displays a sibling at a product link, another colour or size, while the link's product id still names the original. Shoppers and reviewers mean the variant they linked, so that is the source product. The app finds it in the page's own variant list, then in other sites' titles for that product id. Only when both fail does it compare against the shown variant, and the Amazon card says so. For shoes and apparel, if even the shown variant's colour is unknown, every platform reports Couldn't check: matching any colour would be a guess.

## Consequences

- Facts on a substituted page describe the sibling, so its colour, storage and model codes are dropped unless the app falls back to that sibling.
- Results for a link can change when Amazon changes what it shows. The eval marks such cases unstable instead of tuning the app to one moment.
