# Retail Match

Paste an Amazon India product link to find the same product at other Indian stores.

## How it works

1. Read the Amazon product page and identify the selected variant.
2. Use Sarvam to make one short search query from the product details. Use the parsed details directly if the model times out or returns an unsupported query. The parser skips storefront links after empty spec labels.
3. Search Firecrawl with India localization for the first five web results. Run a dedicated Flipkart search in parallel for every product and take its first five results too.
4. Check the distinct public retailer pages from each search as soon as its results arrive. Show a listing when its page confirms the same product and variant.
5. When there are zero exact matches, show similar listings from those same web and Flipkart results. Cards identify observed differences such as another model, colour or storage option.

Search results can include the Amazon page again, duplicates, or unusable links. Each occupies its original search position. Prices, stock and delivery use the evidence on the matched retailer page. The app keeps confirmed stock if a fallback read supplies neither price nor stock. A manufacturer's catalogue can show an MRP. If a live Amazon watch price is unavailable, a price from the matched public page is labelled separately.

Recognized public models can be recovered from the product title when a retailer omits its model field. For example, the app searches for Truke Mega 7 using the selected colour. The dedicated Flipkart search adds the product type for named earbuds and reads the public listing in the default locale. Matching checks Flipkart's selected colour ahead of its generic colour field and keeps the Coffee Brown and Coal Black variants distinct.

The optional delivery PIN defaults to Mumbai `400001`. **Use my location** shares approximate coordinates with BigDataCloud to suggest an editable PIN. The comparison sends the PIN to the server and scopes offer cache entries to it. For fashion, availability follows the Amazon-selected size when available.

## Run locally

Use Node.js 22 or newer and pnpm. Copy `.env.example` to `.dev.vars`. Set `FIRECRAWL_API_KEY` for India-localized search and page reads. Set `SPIDRA_API_KEY` for the PIN-scoped Amazon read and `TINYFISH_API_KEY` for an additional page reader.

```sh
pnpm install
pnpm dev
pnpm check-types
pnpm lint
pnpm test:run
pnpm build
pnpm exec wrangler secret put SPIDRA_API_KEY --name retail-match
pnpm exec wrangler secret put FIRECRAWL_API_KEY --name retail-match
```

Set `DATABASE_URL` to a Neon connection string after applying [the cache schema](db/001_cache.sql). Live checks also work during a cache outage. Parsed Amazon and retailer observations expire after two minutes.

Set `SARVAM_API_KEY` to enable LLM query generation, using `gemma4` by default or `qwen38-27b` via `SARVAM_CHAT_MODEL`. The model call has up to 2.4 seconds. Keep provider keys on the server.

## Cloudflare Workers

The app uses the Next.js App Router API with vinext on Cloudflare Workers. Build it, configure Wrangler secrets, then deploy.

```sh
pnpm build
pnpm exec wrangler secret put TINYFISH_API_KEY --name retail-match
pnpm exec wrangler secret put DATABASE_URL --name retail-match
pnpm deploy
```

Matched products can show **Availability unverified** when purchase evidence for the checked PIN is unavailable. A failed search, comparison timeout or interrupted stream shows an error and leaves any matches already found on the page.

See the [domain glossary](CONTEXT.md) and the [matching decision](docs/adr/0001-evidence-before-match.md).

## Input and capacity

The form and API accept one Amazon India product link. A link pasted without its scheme is normalized to HTTPS. The app also accepts desktop, mobile and Amazon share links that resolve to an India product. Provider text is rendered as text and product links are validated. An unfamiliar store must have a matching product page with evidence of a price or stock. The production page uses a script nonce, and the page and comparison API send `X-Content-Type-Options: nosniff`.

Results stream without pagination. The Worker checks up to five web results and five Flipkart results and caps query generation, search and retailer checks at about 20 seconds after the Amazon result. It enforces an approximate per-IP rate limit at each Cloudflare location and reads fresh observations from the Neon cache. Search and provider quotas bound throughput. High-concurrency capacity needs a measured load test.
