# Retail Match

Paste an Amazon India link for a smartphone, TV, pair of sneakers, or T-shirt, polo or jersey. For each platform that sells that kind of product, Retail Match says whether the same product is **In stock** (with a link), **Out of stock** (with a link) or **Not listed**, or **Couldn't check** when it can't tell.

| Category | Checked on | Must also match |
|---|---|---|
| Smartphones | Flipkart, Croma | RAM and storage |
| Televisions | Flipkart, Croma | Screen size |
| Sneakers | Flipkart, Myntra | Colour |
| T-shirts, polos and jerseys | Flipkart, Myntra | Colour |

How the matching works, for anyone: [docs/how-matching-works.md](docs/how-matching-works.md). The terms: [GLOSSARY.md](GLOSSARY.md). Key decisions: [ADR 0002](docs/adr/0002-marketed-model-matching.md) (rules decide, a language model judges only what rules can't) and [ADR 0003](docs/adr/0003-source-is-the-linked-variant.md) (the linked variant is the source).

## How it works

```
POST /api/compare {url}  →  NDJSON stream: source · one platform result per platform · done
1 Source     read the Amazon page → resolve the linked variant → extract the identity (grounded LLM + parsed facts)
2 Route      category → its two platforms
3 Per platform, in parallel, each result streamed as soon as it is final:
   search     every path at once, union of candidates
   shortlist  title match first (model words, codes, size/storage, colour), ties by reciprocal rank fusion
   read       each candidate's own page; Flipkart: walk its colour/storage/size chips to the source's variant
   decide     hard rules in code → language-model judge only for model/colour equivalence → result
```

| Step | Providers | Why |
|---|---|---|
| Amazon page | Firecrawl raw HTML, Spidra after 12 s | Firecrawl's HTML shows which variant Amazon rendered and the part numbers; Spidra is the fallback |
| Flipkart, Myntra pages and search | direct fetch, Firecrawl if blocked | both serve their page data to a plain client |
| Croma pages | TinyFish, up to 10 pages per call; Firecrawl for misses | Croma blocks direct reads |
| Web search | Parallel, Exa, Tavily, plus one Google-backed lookup (Context.dev, Firecrawl) | each engine finds listings the others miss; apparel titles leave out the style code, so a code search finds them |
| Language model | Sarvam gemma4, Qwen on failure | identity extraction, search aliases, the judge |

The Google-backed lookup searches by model code where the platform shows it, else by name. A code lookup asks Context.dev and Firecrawl together; a name lookup falls over from Context.dev to Firecrawl.

## Reliability

- **Hedging and failover.** A provider that is slow gets a second provider started beside it; the first usable answer wins. A provider that fails hands over at once.
- **Bounded time.** 45 s per comparison, each provider call with its own timeout. Each platform card appears as soon as it is final.
- **Honest results.** Not listed needs at least one working search and every shortlisted listing read and ruled out. Anything less is Couldn't check, with Retry. Failures are never cached.
- **Validated inputs.** One Amazon India link (or share link), validated and canonicalised; provider responses are schema-checked; text the language model returns about a product must appear on the Amazon page.

## Caching (Workers KV)

| Key | TTL | Holds |
|---|---|---|
| `source:v1:<asin>` | 7 days | the extracted source product (not stored when its colour is unknown) |
| `match:v1:<platform>:<asin>` | 24 h | which listing matched, or none; stock is re-read |
| `page:v1:<platform>:<id>` | 10 min | a read listing, with its stock |

The cache fails open: an outage costs speed, never an answer.

## Observability

Each comparison is one PostHog trace: a `comparison_completed` event (outcome, latency, state per platform), a `platform_checked` event per platform (search paths and hit counts, every shortlisted listing with its verdict, the pick) and an `$ai_generation` event per language-model call. Events are sent after the response.

## Evaluation

`eval/golden.json` holds the reviewers' 20 links and 40 hand-checked outcomes. Notes record where today's pages differ from what the reviewers saw, and duplicate listings verified to be the same product.

```sh
pnpm eval                      # in-process, keys from .dev.vars, four comparisons at a time like the reviewers
pnpm eval --verbose            # plus every search path, shortlisted listing, verdict, judge answer and provider call count
pnpm eval --only tv,vivo       # cases whose category or name matches
pnpm eval --base <url>         # against a running app: local dev, a preview version or production
```

Latest (2026-12-06): **17/20 links fully right** (both platforms) in three of five runs, 14–16 in the others; phones and TVs 5/5. The previous version scored 1/20. Persistent misses:

- **Nike Court Vision Alta on Myntra:** the listing is titled "Nike Women Leather Sneakers" and ranks last in Myntra's own search; the app says Couldn't check.
- **Puma Essential Polo on Myntra:** listed as "Puma Men Slim Fit Polo T-shirt" in Maroon, too deep in every search.
- **Nike Revolution 8:** Amazon no longer shows the variant the reviewers saw at that link.

Run-to-run swing comes from provider throttling (see Limits), store search results and the judge.

## Run locally

Node.js 22+ and pnpm. Copy `.env.example` to `.dev.vars` (git-ignored) and fill in the keys.

```sh
pnpm install
pnpm dev                       # http://localhost:5173
pnpm check-types && pnpm lint && pnpm test:run
pnpm eval
```

## Deploy (Cloudflare Workers)

The Worker needs a KV namespace bound as `CACHE`, the `COMPARE_LIMIT` rate limit and these secrets: `FIRECRAWL_API_KEY`, `SPIDRA_API_KEY`, `TINYFISH_API_KEY`, `TAVILY_API_KEY`, `PARALLEL_API_KEY`, `CONTEXT_DEV_API_KEY`, `EXA_API_KEY`, `SARVAM_API_KEY`, `POSTHOG_KEY` (and optionally `POSTHOG_HOST`).

```sh
pnpm exec wrangler secret put TAVILY_API_KEY --name retail-match   # one per secret
pnpm build && pnpm exec wrangler versions upload                   # preview version, then: pnpm eval --base <preview URL>
pnpm exec wrangler versions deploy                                 # promote
```

## Limits and how this scales

- **Provider quotas set throughput today.** Firecrawl's plan allows 10 scrapes and 10 searches a minute; the reviewers' four-at-a-time load exceeds that, and Amazon reads then fall back to Spidra, which can't tell which variant Amazon rendered. Repeated links are served from KV.
- **Workers plan.** A comparison makes about 40–60 outbound requests and parses megabyte pages, which needs Workers Paid (Workers Free allows 50 subrequests and 10 ms of CPU per request).
- **Scale path.** Crawl the four platforms' catalogues ahead of time into an index keyed by brand, model code and attributes, with vector retrieval for generic titles. Matching then reads a few pages live for stock instead of searching. A Durable Object can meter each provider's quota globally, and a queue can absorb bursts.
