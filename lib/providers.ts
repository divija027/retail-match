import { z } from "zod";
import { amazonShortUrl, amazonUrl, BLINKIT, BOAT, BOMBAY, CASIO, HAVELLS, listingKey, matchesHost, MYNTRA, normalized, productUrl, type Identity, type Observation, type Retailer } from "./domain.ts";
import { parseIdentity, type ProductPage } from "./parse.ts";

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

async function fireSearch(query: string, key: string, signal: AbortSignal, limit: number): Promise<SearchHit[]> {
  const response = await fetch("https://api.firecrawl.dev/v2/search", {
    method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ query, location: "India", country: "IN", sources: ["web"], limit, timeout: 2300 }),
    signal: within(signal, 2500),
  });
  const result = z.object({ success: z.literal(true),
    data: z.object({ web: z.array(searchHit.extend({ description: z.string().optional() })).max(50).default([]) }),
  }).parse(await data(response));
  return result.data.web.filter(hit => {
    const url = URL.parse(hit.url);
    return url?.protocol === "https:" && !/(?:^|\.)google\.(?:com|co\.in)$/.test(url.hostname);
  }).map(({ url, title, snippet, description }) => ({
    url, title, snippet: description ?? snippet,
  }));
}

export async function search(query: string, signal: AbortSignal, limit = 10): Promise<SearchHit[]> {
  const firecrawl = process.env.FIRECRAWL_API_KEY;
  let preferred: SearchHit[] | null = null;
  if (firecrawl) {
    preferred = await fireSearch(query, firecrawl, signal, limit).catch(() => null);
    const exact = query.match(/"([^"]{3,120})"/)?.[1];
    const token = exact && normalized(exact).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const model = token && new RegExp("(?:^|[^a-z0-9])" + token + "(?=$|[^a-z0-9])", "i");
    if (preferred?.some(hit => !model || model.test(normalized(hit.title + " " + hit.url.replace(/[-_/]/g, " "))))) {
      return preferred;
    }
  }
  const token = process.env.TINYFISH_API_KEY;
  if (token) {
    const url = new URL("https://api.search.tinyfish.ai/");
    url.search = new URLSearchParams({ query, location: "IN", language: "en" }).toString();
    try {
      const response = await fetch(url, { headers: { "X-API-Key": token }, signal });
      return [...searchData.parse(await data(response)).results, ...(preferred ?? [])];
    } catch (error) {
      if (preferred) return preferred;
      throw error;
    }
  }
  const tavily = process.env.TAVILY_API_KEY;
  if (!tavily) {
    if (preferred) return preferred;
    throw new Error("search provider unavailable");
  }
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST", headers: { Authorization: "Bearer " + tavily, "Content-Type": "application/json" },
    body: JSON.stringify({ query, country: "India", search_depth: "basic", max_results: 10 }), signal,
  });
  const payload = z.object({ results: z.array(z.object({ url: z.string(), title: z.string(), content: z.string() })) }).parse(await data(response));
  return [...payload.results.map(hit => ({ ...hit, snippet: hit.content })), ...(preferred ?? [])];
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

async function tinyPageAt(url: string, signal: AbortSignal) {
  const token = process.env.TINYFISH_API_KEY;
  if (!token) return null;
  const response = await fetch("https://api.fetch.tinyfish.ai", {
    method: "POST", headers: { "X-API-Key": token, "Content-Type": "application/json" },
    body: JSON.stringify({ urls: [url], format: "markdown", per_url_timeout_ms: 4500 }), signal,
  });
  return tinyPage.parse(await data(response)).results[0];
}

export async function tinyRead(url: string, signal: AbortSignal, retailer?: Retailer): Promise<ProductPage | null> {
  const item = await tinyPageAt(url, signal);
  if (!item || !validReturnedUrl(url, item.final_url ?? item.url, retailer)) return null;
  return { url, title: item.title ?? "", text: item.text };
}

export async function fireRead(url: string, signal: AbortSignal, retailer?: Retailer, maxAge = retailer === CASIO ? 86_400_000 : 0): Promise<ProductPage | null> {
  const token = process.env.FIRECRAWL_API_KEY;
  if (!token) return null;
  const response = await fetch("https://api.firecrawl.dev/v2/scrape", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true, location: { country: "IN", languages: ["en-IN"] }, maxAge }),
    signal,
  });
  const result = firePage.parse(await data(response)).data;
  if ((result.metadata.statusCode && result.metadata.statusCode >= 400)
    || !result.metadata.url || !validReturnedUrl(url, result.metadata.url, retailer)) return null;
  return { url, title: result.metadata.title ?? "", text: result.markdown };
}

const catalogProduct = z.object({
  "@type": z.literal("Product"),
  name: z.string().max(500),
  brand: z.object({ name: z.string().max(100) }),
  color: z.string().max(100).optional(),
  offers: z.object({ price: z.coerce.number().positive().max(100_000_000),
    priceCurrency: z.literal("INR"), availability: z.string().optional() }),
});

const myntraProduct = z.object({ pdpData: z.object({
  id: z.number().int().positive(), name: z.string().max(500), brand: z.object({ name: z.string().max(100) }),
  price: z.object({ discounted: z.number().positive().max(100_000_000) }),
  sizes: z.array(z.object({ available: z.boolean() })).min(1).max(100),
}) });

export async function myntraWatchRead(input: string, signal: AbortSignal): Promise<Observation | null> {
  const url = productUrl(input, MYNTRA);
  if (!url) return null;
  const target = new URL(url);
  target.hostname = "www.myntra.com";
  const response = await fetch(target, { redirect: "error", signal });
  if (!response.ok || !validReturnedUrl(url, response.url || url, MYNTRA)) return null;
  const html = await response.text();
  const payload = html.match(/<script>\s*window\.__myx\s*=\s*(\{[\s\S]{1,400000}?\})\s*;?\s*<\/script>/)?.[1];
  if (!payload) return null;
  const parsed = myntraProduct.safeParse(JSON.parse(payload));
  if (!parsed.success) return null;
  const item = parsed.data.pdpData;
  if (listingKey(url) !== MYNTRA.host + ":" + item.id) return null;
  const identity = parseIdentity(item.name, ["Brand: " + item.brand.name,
    ...(target.pathname.startsWith("/watches/") ? ["Product Type: Watch"] : [])]);
  return { url: target.href, identity, offer: {
    price: Math.round(item.price.discounted * 100), fee: null,
    stock: item.sizes.some(size => size.available) ? "in_stock" : "out_of_stock",
    delivery: "unknown", checkedSize: null, checkedAt: new Date().toISOString(),
  } };
}

export async function catalogRead(url: string, retailer: Retailer, signal: AbortSignal): Promise<Observation | null> {
  if (retailer !== HAVELLS && retailer !== BLINKIT) return null;
  const response = await fetch(url, { redirect: "error", signal });
  if (!response.ok || !validReturnedUrl(url, response.url || url, retailer)) return null;
  const html = await response.text();
  const blocks = html.matchAll(/<script\b[^>]{0,512}type=["']application\/ld\+json["'][^>]{0,256}>\s*([\s\S]{1,60000}?)<\/script>/gi);
  for (const [, block] of blocks) {
    let json: unknown;
    try { json = JSON.parse(block); } catch { continue; }
    const parsed = catalogProduct.safeParse(json);
    if (!parsed.success) continue;
    const product = parsed.data;
    const identity = parseIdentity(product.name.replace(/&amp;/g, "&").trim(), [
      "Brand: " + product.brand.name, ...(product.color ? ["Colour: " + product.color] : []),
    ]);
    const stock = retailer === BLINKIT ? "unknown" : product.offers.availability?.endsWith("/InStock") ? "in_stock"
      : product.offers.availability?.endsWith("/OutOfStock") ? "out_of_stock" : "unknown";
    return { url, identity, offer: {
      price: Math.round(product.offers.price * 100), fee: null, stock, delivery: "unknown", checkedSize: null, checkedAt: new Date().toISOString(),
    } };
  }
  return null;
}

async function shopifyProduct(ajax: URL, retailer: Retailer, signal: AbortSignal): Promise<unknown> {
  const direct = await fetch(ajax, {
    headers: { "Accept-Language": "en-IN", Accept: "application/json" }, redirect: "error", signal: within(signal, 1600),
  }).then(data).catch(() => null);
  if (direct) return direct;
  const page = await tinyPageAt(ajax.href, signal);
  const destination = page && URL.parse(page.final_url ?? page.url);
  if (!destination || !matchesHost(destination, retailer.host) || destination.pathname !== ajax.pathname) return null;
  return JSON.parse(page.text.replace(/\\([_*|])/g, "$1"));
}

export async function shopifyRead(input: string, retailer: Retailer, source: Identity, signal: AbortSignal): Promise<Observation | null> {
  if (retailer !== BOAT && retailer !== BOMBAY) return null;
  const canonical = productUrl(input, retailer);
  if (!canonical) return null;
  const sku = retailer === BOMBAY && source.model !== source.modelName ? source.model : null;
  if (!source.colour && !source.productCode && !sku) return null;
  const url = new URL(new URL(canonical).pathname.replace(/\/$/, ""), "https://www." + retailer.host);
  const ajax = new URL(url);
  ajax.pathname += ".js";
  ajax.search = "?country=IN&currency=INR";
  const parsed = z.object({
    title: z.string().max(500),
    options: z.array(z.object({ name: z.string(), position: z.number().int().min(1).max(3) })).max(3),
    variants: z.array(z.object({
      id: z.number().int().positive(), options: z.array(z.string().max(160)).max(3),
      barcode: z.string().max(30).nullish(), price: z.number().int().nonnegative(), available: z.boolean(),
      sku: z.string().max(140).nullish(),
    })).max(250),
  }).safeParse(await shopifyProduct(ajax, retailer, signal));
  if (!parsed.success) return null;
  const product = parsed.data;
  const option = product.options.find(value => /^colou?r$/i.test(value.name));
  const matches = product.variants.filter(variant => {
    const colour = option && variant.options[option.position - 1];
    if (sku && variant.sku) return normalized(sku) === normalized(variant.sku);
    return (variant.barcode && source.productCode === variant.barcode.padStart(14, "0"))
      || (source.colour && colour && normalized(source.colour) === normalized(colour));
  });
  if (matches.length !== 1) return null;
  const [variant] = matches;
  const sameSku = sku && variant.sku && normalized(sku) === normalized(variant.sku);
  const colour = (option && variant.options[option.position - 1]) || (sameSku ? source.colour : null);
  const facts = ["Brand: " + retailer.name, ...(colour ? ["Colour: " + colour] : []),
    ...(sameSku ? ["Item model number: " + variant.sku] : []), ...(variant.barcode ? ["GTIN: " + variant.barcode] : [])];
  url.searchParams.set("variant", String(variant.id));
  return {
    url: url.toString(), identity: parseIdentity(product.title, facts),
    offer: {
      price: variant.price, fee: null, stock: variant.available ? "in_stock" : "out_of_stock",
      delivery: "unknown", checkedSize: null, checkedAt: new Date().toISOString(),
    },
  };
}
