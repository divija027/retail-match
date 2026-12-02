# Retail Match

Paste an Amazon India product link to look for the same product on other Indian stores. Retailer checks stop after about 12 seconds. Spidra’s Amazon check runs alongside retailer discovery and can finish later.

## How it works

Think of it like looking for the same toy in two shops. First, we read the name and special number on the box. Then we look for a box with the same number in the other shops. We check its size or colour too. Finally, we ask each shop whether it can send that exact box to Mumbai and how much it costs.

| Product | Retailers | Fields to check |
| --- | --- | --- |
| Phones | Flipkart, Croma | Brand, model, RAM, storage |
| TVs | Flipkart, Croma | Brand, full model, screen size |
| Sneakers and apparel | Flipkart, Myntra | Brand, model or style code, colour |
| Watches | Flipkart, Myntra | Brand and full manufacturer model or verified local product code |
| Other products | Flipkart | Matching barcode or ISBN, or brand and manufacturer model with matching variant details |

Every Amazon India product category can enter the comparison. Firecrawl searches the open web with India localization using the public model and product title. The app also checks its default retailers independently and can show up to three additional stores. A branded model link can appear when the exact variant or purchase details are unverified. When no exact Flipkart listing can be confirmed, the app can suggest up to three similar Flipkart products separately. Fashion availability follows the Amazon-selected size when available. Stock and delivery are separate. The app checks the optional delivery PIN and defaults to Mumbai `400001`. **Use my location** prompts for permission and sends approximate coordinates from the browser to BigDataCloud to suggest an editable PIN. The comparison API receives the PIN, and offer cache entries are scoped to it.

Spidra requests the Amazon listing and applies the checked PIN. An exact-ASIN search result can provide the initial name and start discovery while the live offer loads. Retailer results based on that early information are provisional until the Amazon variant is confirmed. If Spidra adds the variant SKU, the app can recheck the official Bombay Shaving Company store with that SKU. Retailers that only expose public, unscoped stock data can show an observed price or stock signal with delivery still unverified.

Watch discovery searches both the manufacturer model and the local product code when available. It reads Myntra’s public product data and can use Firecrawl’s India-localized page reads for Myntra and Flipkart. The Casio India catalogue can show an MRP. When Amazon has no live watch price, the app can show a separately labelled price from the matching Amazon product page. MRP and page prices are excluded from delivered-price comparisons.

## Run locally

Use Node.js 22 or newer and pnpm. Copy `.env.example` to `.dev.vars`. Set `SPIDRA_API_KEY` for Amazon, `FIRECRAWL_API_KEY` for Firecrawl Search with India localization, and `TINYFISH_API_KEY` for retailer page reads and fallback discovery. The fallback also uses India localization.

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

Set `DATABASE_URL` to a Neon connection string after applying [the cache schema](db/001_cache.sql). Live checks also work during a cache outage. Offer records expire after two minutes and source identity after a day. The database stores only parsed observations and ranking scores.

Set `SARVAM_API_KEY` to enable evidence-checked extraction, using `gemma4` by default or `qwen38-27b` via `SARVAM_CHAT_MODEL`. Set `EMBEDDINGS_ENABLED=true` only when the Sarvam account has access to EmbeddingGemma 2. Set `TYPESAFE_API_KEY` to enable optional Jev reranking. Keep provider keys on the server. On uncertain inputs, extraction has up to 2.4 seconds and ranking has up to 2.3 seconds when the overall deadline leaves room. A failed decision call keeps the available embedding order.

## Cloudflare Workers

The app uses the Next.js App Router API with vinext on Cloudflare Workers. Build it, configure Wrangler secrets, then deploy.

```sh
pnpm build
pnpm exec wrangler secret put TINYFISH_API_KEY --name retail-match
pnpm exec wrangler secret put DATABASE_URL --name retail-match
pnpm deploy
```

The app reports **Couldn’t verify** when a retailer blocks a read, omits a required field or lacks explicit purchase evidence for the checked PIN. The first version uses the item and location evidence visible on public product pages.

See the [domain glossary](CONTEXT.md) and the [matching decision](docs/adr/0001-evidence-before-match.md).

## Input and capacity

The form and API accept one Amazon India product link. A link pasted without its scheme is normalized to HTTPS. The app also accepts desktop, mobile and Amazon share links that resolve to an India product. Provider text is rendered as text and product links are validated. An unfamiliar store must have a matching product page with observed price and stock before it can appear. The production page uses a script nonce, and the page and comparison API send `X-Content-Type-Options: nosniff`.

Results stream without pagination. The comparison caps the default retailer cards and includes up to three additional retailers. The Worker caps discovery and product-page checks, enforces an approximate per-IP rate limit at each Cloudflare location, and reads fresh offers from the Neon cache. Search and provider quotas bound throughput. High-concurrency capacity needs a measured load test.
