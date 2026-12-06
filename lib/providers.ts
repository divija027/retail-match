import { z } from "zod";
import { amazonShortUrl, amazonUrl } from "./domain.ts";

// Flipkart and Myntra serve their page data to an honest client name; no browser imitation.
const UA = "RetailMatch/1.0";
export type SearchHit = { url: string; title: string; text: string };
export type Attempt<T> = (signal: AbortSignal) => Promise<T | null>;

export const within = (signal: AbortSignal, ms: number) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);

// Hedged requests: start the next provider when the current one fails or is still silent after hedgeMs.
// The first usable answer wins and the others are cancelled.
export function hedge<T>(attempts: Attempt<T>[], signal: AbortSignal, hedgeMs: number): Promise<T | null> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(null);
    const stop = new AbortController();
    const shared = AbortSignal.any([signal, stop.signal]);
    let next = 0, running = 0, done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: T | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop.abort();
      resolve(value);
    };
    const launch = () => {
      clearTimeout(timer);
      if (done) return;
      if (next >= attempts.length) {
        if (running === 0) finish(null);
        return;
      }
      const attempt = attempts[next++];
      running++;
      attempt(shared).catch(() => null).then(value => {
        running--;
        if (value != null) finish(value);
        else launch();
      });
      timer = setTimeout(launch, hedgeMs);
    };
    signal.addEventListener("abort", () => finish(null), { once: true });
    launch();
  });
}

const key = (name: string) => process.env[name] || null;

async function json(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error("provider HTTP " + response.status);
  return response.json();
}

export async function fetchHtml(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en-IN,en;q=0.9", Accept: "text/html" }, signal });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.text();
}

// maxAge lets Firecrawl serve its own cache: long for Amazon identity, short for stock.
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((done, fail) => {
  const timer = setTimeout(done, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); fail(signal.reason); }, { once: true });
});

export async function firecrawlHtml(url: string, signal: AbortSignal, maxAge: number): Promise<string | null> {
  const token = key("FIRECRAWL_API_KEY");
  if (!token) return null;
  const scrape = () => fetch("https://api.firecrawl.dev/v2/scrape", {
    method: "POST", signal, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ url, formats: ["rawHtml"], onlyMainContent: false, maxAge, timeout: 30_000, location: { country: "IN", languages: ["en-IN"] } }),
  });
  let response = await scrape();
  if (response.status === 429) {
    // Throttled (10 scrapes a minute on this plan): wait out Retry-After once, capped, because Firecrawl's raw page
    // shows what Spidra's parse lacks (which child Amazon rendered, part numbers).
    void response.body?.cancel().catch(() => {});
    await sleep(Math.min(Number(response.headers.get("retry-after")) || 4, 8) * 1000, signal);
    response = await scrape();
  }
  const body = await json(response);
  const data = z.object({ data: z.object({ rawHtml: z.string(), metadata: z.object({ statusCode: z.number().optional() }).optional() }) }).parse(body).data;
  return (data.metadata?.statusCode ?? 200) < 400 ? data.rawHtml : null;
}

export async function firecrawlSearch(query: string, signal: AbortSignal, limit = 10): Promise<SearchHit[]> {
  const token = key("FIRECRAWL_API_KEY");
  if (!token) throw new Error("Firecrawl is not configured");
  const body = await json(await fetch("https://api.firecrawl.dev/v2/search", {
    method: "POST", signal, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ query, limit, country: "IN", location: "India", sources: [{ type: "web" }], timeout: 15_000 }),
  }));
  const hits = z.object({ data: z.object({ web: z.array(z.object({ url: z.string(), title: z.string().nullish(), description: z.string().nullish() })).default([]) }) }).parse(body);
  return hits.data.web.map(hit => ({ url: hit.url, title: hit.title ?? "", text: hit.description ?? "" }));
}

export async function tavilySearch(query: string, signal: AbortSignal, domains: string[] = [], max = 10): Promise<SearchHit[]> {
  const token = key("TAVILY_API_KEY");
  if (!token) throw new Error("Tavily is not configured");
  const body = await json(await fetch("https://api.tavily.com/search", {
    method: "POST", signal, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ query, max_results: max, search_depth: "basic", topic: "general", country: "india", ...(domains.length ? { include_domains: domains } : {}) }),
  }));
  const hits = z.object({ results: z.array(z.object({ url: z.string(), title: z.string().nullish(), content: z.string().nullish() })) }).parse(body);
  return hits.results.map(hit => ({ url: hit.url, title: hit.title ?? "", text: hit.content ?? "" }));
}

// Context.dev's search is Google-backed like Firecrawl's and allows 30 searches a minute (Firecrawl: 10).
export async function contextSearch(query: string, signal: AbortSignal): Promise<SearchHit[]> {
  const token = key("CONTEXT_DEV_API_KEY");
  if (!token) throw new Error("Context.dev is not configured");
  const body = await json(await fetch("https://api.context.dev/v1/web/search", {
    method: "POST", signal, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ query, numResults: 10, country: "in" }), // a site: operator returns more hits than includeDomains
  }));
  const hits = z.object({ results: z.array(z.object({ url: z.string(), title: z.string().nullish(), description: z.string().nullish() })) }).parse(body);
  return hits.results.map(hit => ({ url: hit.url, title: hit.title ?? "", text: hit.description ?? "" }));
}

// Exa ranks by meaning as well as words, so it finds generic-titled listings by name or by one exact code.
export async function exaSearch(query: string, signal: AbortSignal, domains: string[]): Promise<SearchHit[]> {
  const token = key("EXA_API_KEY");
  if (!token) throw new Error("Exa is not configured");
  const body = await json(await fetch("https://api.exa.ai/search", {
    method: "POST", signal, headers: { "x-api-key": token, "Content-Type": "application/json" },
    body: JSON.stringify({ query, type: "auto", numResults: 10, includeDomains: domains }),
  }));
  const hits = z.object({ results: z.array(z.object({ url: z.string(), title: z.string().nullish() })) }).parse(body);
  return hits.results.map(hit => ({ url: hit.url, title: hit.title ?? "", text: "" }));
}

// Parallel takes several phrasings in one request and allows 600 searches a minute; fast mode answers in about a second.
export async function parallelSearch(queries: string[], objective: string, signal: AbortSignal, domains: string[]): Promise<SearchHit[]> {
  const token = key("PARALLEL_API_KEY");
  if (!token) throw new Error("Parallel is not configured");
  const body = await json(await fetch("https://api.parallel.ai/v1/search", {
    method: "POST", signal, headers: { "x-api-key": token, "Content-Type": "application/json" },
    body: JSON.stringify({ objective, search_queries: queries.slice(0, 5), mode: "fast",
      advanced_settings: { source_policy: { include_domains: domains }, max_results: 10, location: "in" } }),
  }));
  const hits = z.object({ results: z.array(z.object({ url: z.string(), title: z.string().nullish(), excerpts: z.array(z.string()).nullish() })) }).parse(body);
  return hits.results.map(hit => ({ url: hit.url, title: hit.title ?? "", text: (hit.excerpts ?? []).join(" ").slice(0, 500) }));
}

const tinyPage = z.object({
  url: z.string(), final_url: z.string().nullish(), title: z.string().nullish(), text: z.string(),
  unmatched_selectors: z.array(z.string()).nullish(),
});
export type TinyPage = z.infer<typeof tinyPage>;

// perUrlMs must stay under the caller's own timeout: TinyFish then returns the pages it has and lists the slow ones
// in errors, instead of the whole batch being lost to one slow page.
export async function tinyfishFetch(urls: string[], signal: AbortSignal, options: { selectors?: string[]; ttl?: number; perUrlMs?: number } = {}): Promise<TinyPage[]> {
  const token = key("TINYFISH_API_KEY");
  if (!token) throw new Error("TinyFish is not configured");
  const body = await json(await fetch("https://api.fetch.tinyfish.ai", {
    method: "POST", signal, headers: { "X-API-Key": token, "Content-Type": "application/json" },
    body: JSON.stringify({ urls, format: "markdown", per_url_timeout_ms: options.perUrlMs ?? 25_000, ...(options.ttl !== undefined ? { ttl: options.ttl } : {}),
      ...(options.selectors ? { include_selectors: options.selectors } : {}) }),
  }));
  return z.object({ results: z.array(tinyPage) }).parse(body).results;
}

const spidraJob = z.object({ status: z.string(), jobId: z.string().optional(), result: z.object({
  data: z.array(z.object({ structuredData: z.unknown() })).optional(), content: z.unknown(),
}).nullish() });

// Spidra's Amazon parser returns structured JSON; wait:true answers in the same request when it can.
export async function spidraAmazon(url: string, signal: AbortSignal): Promise<unknown> {
  const token = key("SPIDRA_API_KEY");
  if (!token) return null;
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  let job = spidraJob.parse(await json(await fetch("https://api.spidra.io/api/scrape", {
    method: "POST", signal, headers, body: JSON.stringify({ urls: [{ url }], output: "json", wait: true }),
  })));
  while (["queued", "waiting", "pending", "active", "running"].includes(job.status) && job.jobId) {
    await new Promise(done => setTimeout(done, 2000));
    if (signal.aborted) return null;
    job = { ...spidraJob.parse(await json(await fetch("https://api.spidra.io/api/scrape/" + job.jobId, { headers, signal }))), jobId: job.jobId };
  }
  return job.status === "completed" ? job.result?.data?.[0]?.structuredData ?? job.result?.content ?? null : null;
}

export async function resolveAmazonLink(input: string, signal: AbortSignal) {
  let short = amazonShortUrl(input);
  for (let hop = 0; short && hop < 3; hop++) {
    const response = await fetch(short, { redirect: "manual", signal });
    void response.body?.cancel().catch(() => {});
    const location = response.headers.get("location");
    if (response.status < 300 || response.status > 399 || !location) return null;
    const destination = URL.parse(location, short)?.href;
    if (!destination) return null;
    const product = amazonUrl(destination);
    if (product) return product;
    short = amazonShortUrl(destination);
  }
  return null;
}
