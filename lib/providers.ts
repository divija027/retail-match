import { z } from "zod";
import { amazonShortUrl, amazonUrl, listingKey, matchesHost, productUrl, type Retailer } from "./domain.ts";
import type { ProductPage } from "./parse.ts";

const searchHit = z.object({ url: z.string().max(2000), title: z.string().default(""), snippet: z.string().default("") });
export type SearchHit = z.infer<typeof searchHit>;
const searchData = z.object({ results: z.array(searchHit).max(50) });
const tinyPage = z.object({
  results: z.array(z.object({ url: z.string(), final_url: z.string().optional(), title: z.string().nullable().optional(), text: z.string().max(600_000) })),
});
const firePage = z.object({
  data: z.object({
    markdown: z.string().max(600_000),
    metadata: z.object({ title: z.string().optional(), url: z.string().optional(), statusCode: z.number().optional() }),
  }),
});

export function within(signal: AbortSignal, ms: number) {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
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

async function data(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error("provider HTTP " + response.status);
  return await response.json();
}

export async function search(query: string, signal: AbortSignal, google = false): Promise<SearchHit[]> {
  const serper = google && process.env.SERPER_API_KEY;
  if (serper) {
    const response = await fetch("https://google.serper.dev/search", {
      method: "POST", headers: { "X-API-KEY": serper, "Content-Type": "application/json" },
      body: JSON.stringify({ q: query, gl: "in", hl: "en", num: 10 }), signal,
    });
    const parsed = z.object({ organic: z.array(searchHit.extend({ url: z.string().optional(), link: z.string() })).default([]) }).parse(await data(response));
    return parsed.organic.map(hit => ({ ...hit, url: hit.link }));
  }
  const token = process.env.TINYFISH_API_KEY;
  if (token) {
    const url = new URL("https://api.search.tinyfish.ai/");
    url.search = new URLSearchParams({ query, location: "IN", language: "en" }).toString();
    const response = await fetch(url, { headers: { "X-API-Key": token }, signal });
    return searchData.parse(await data(response)).results;
  }
  const tavily = process.env.TAVILY_API_KEY;
  if (!tavily) throw new Error("search provider not configured");
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST", headers: { Authorization: "Bearer " + tavily, "Content-Type": "application/json" },
    body: JSON.stringify({ query, country: "India", search_depth: "basic", max_results: 10 }), signal,
  });
  const payload = z.object({ results: z.array(z.object({ url: z.string(), title: z.string(), content: z.string() })) }).parse(await data(response));
  return payload.results.map(hit => ({ ...hit, snippet: hit.content }));
}

function validReturnedUrl(original: string, returned: string, retailer?: Retailer) {
  if (retailer) {
    const destination = productUrl(returned, retailer);
    if (!destination) return false;
    if (listingKey(destination) === listingKey(original)) return true;
    if (retailer.host !== "flipkart.com") return false;
    const before = new URL(original);
    const after = new URL(destination);
    return !before.searchParams.has("pid")
      && before.pathname.match(/\/p\/(itm[a-z0-9]+)\/?$/i)?.[1] === after.pathname.match(/\/p\/(itm[a-z0-9]+)\/?$/i)?.[1];
  }
  const actual = URL.parse(returned);
  return actual && matchesHost(actual, "amazon.in") && amazonUrl(returned)?.split("?")[0] === original.split("?")[0];
}

export async function tinyRead(url: string, signal: AbortSignal, retailer?: Retailer): Promise<ProductPage | null> {
  const token = process.env.TINYFISH_API_KEY;
  if (!token) return null;
  const response = await fetch("https://api.fetch.tinyfish.ai", {
    method: "POST", headers: { "X-API-Key": token, "Content-Type": "application/json" },
    body: JSON.stringify({ urls: [url], format: "markdown", per_url_timeout_ms: 4500 }), signal,
  });
  const item = tinyPage.parse(await data(response)).results[0];
  if (!item || !validReturnedUrl(url, item.final_url ?? item.url, retailer)) return null;
  return { url, title: item.title ?? "", text: item.text };
}

export async function fireRead(url: string, signal: AbortSignal, retailer?: Retailer): Promise<ProductPage | null> {
  const token = process.env.FIRECRAWL_API_KEY;
  if (!token) return null;
  const response = await fetch("https://api.firecrawl.dev/v2/scrape", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true, location: { country: "IN", languages: ["en-IN"] }, maxAge: 0 }),
    signal,
  });
  const result = firePage.parse(await data(response)).data;
  if ((result.metadata.statusCode && result.metadata.statusCode >= 400)
    || !result.metadata.url || !validReturnedUrl(url, result.metadata.url, retailer)) return null;
  return { url, title: result.metadata.title ?? "", text: result.markdown };
}
