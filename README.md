# Retail Match

Paste an Amazon India product link to look for the same product on other Indian stores. The app streams retailer results as each check finishes and stops unresolved work after about 12 seconds.

## How it works

Think of it like looking for the same toy in two shops. First, we read the name and special number on the box. Then we look for a box with the same number in the other shops. We check its size or colour too. Finally, we ask each shop whether it can send that exact box to Mumbai and how much it costs.

| Product | Retailers | Fields to check |
| --- | --- | --- |
| Phones | Flipkart, Croma | Brand, model, RAM, storage |
| TVs | Flipkart, Croma, and additional supported stores found by search | Brand, full model, screen size |
| Sneakers and apparel | Flipkart, Myntra | Brand, model or style code, colour |

Fashion availability follows the Amazon-selected size when available. Stock and delivery to Mumbai `400001` are separate. The app shows the observed item price and known fees. Search snippets and model scores help find pages. Required product fields on the page determine whether they match.

## Run locally

Use Node.js 22 or newer and pnpm. Copy `.env.example` to `.dev.vars` and set `TINYFISH_API_KEY`. TinyFish supplies India-localized discovery and product-page reads. A `SERPER_API_KEY` enables Google results for broader TV discovery. When it is absent, external discovery uses the configured India-localized search provider.

```sh
pnpm install
pnpm dev
pnpm check-types
pnpm lint
pnpm test:run
pnpm build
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

The app reports **Couldn’t verify** when a retailer blocks a read, omits a required field or lacks explicit purchase evidence for the checked PIN. Generic delivery banners are insufficient to confirm serviceability. The first version reads public product pages and does not interact with delivery forms. Broader TV discovery verifies additional retailer domains from the supported-store list.

See the [domain glossary](CONTEXT.md) and the [matching decision](docs/adr/0001-evidence-before-match.md).

## Input and capacity

The form and API accept one HTTPS Amazon India product link. Provider text is rendered as text and product links come from approved retailer domains. The production page uses a script nonce, and the page and comparison API send `X-Content-Type-Options: nosniff`.

Results stream without pagination. The main comparison shows two retailer cards, with up to two additional TV results. The Worker caps discovery and product-page checks, enforces an approximate per-IP rate limit at each Cloudflare location, and reads fresh offers from the Neon cache. Search and provider quotas still bound throughput. The comparison design is ready for demo traffic; high-concurrency capacity needs a measured load test.
