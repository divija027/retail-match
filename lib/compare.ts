import { cache, type Cache } from "./cache.ts";
import {
  AMAZON_READ_MS, BLINKIT, BOAT, BOMBAY, CASIO, compareIdentity, DEADLINE_MS, FLIPKART, HAVELLS, listingKey,
  MYNTRA, PIN, productUrl, resultFor, retailerFromSearch, type CompareEvent, type Identity, type Observation, type Retailer,
} from "./domain.ts";
import { productQuery } from "./models.ts";
import { parseProduct } from "./parse.ts";
import { catalogRead, fireRead, myntraWatchRead, search, shopifyRead, tinyRead, within } from "./providers.ts";
import { spidraRead } from "./spidra.ts";

type Emit = (event: CompareEvent) => void;

function namedEarbuds(source?: Identity) {
  return !!source?.modelName && /\bearbuds?\b/i.test(source.name);
}

async function readPage(url: string, pin: string, signal: AbortSignal, retailer?: Retailer, source?: Identity) {
  const watch = source?.category === "watch" && (retailer === MYNTRA || retailer === FLIPKART);
  const localized = watch || (retailer === FLIPKART && namedEarbuds(source));
  const fireFirst = !!process.env.FIRECRAWL_API_KEY && (retailer === CASIO || localized || !process.env.TINYFISH_API_KEY);
  const second = fireFirst ? tinyRead : fireRead;
  const read = within(signal, retailer === FLIPKART && fireFirst ? 7500 : 4800);
  const page = await (fireFirst ? fireRead(url, read, retailer, localized ? 120_000 : undefined)
    : tinyRead(url, read, retailer)).catch(() => null);
  const observed = page && parseProduct(page, source?.size, pin);
  if (observed && (!source || compareIdentity(source, observed.identity) === "match")
    && (observed.offer.price !== null || observed.offer.mrp !== undefined)) return observed;
  const other = await second(url, within(signal, 2800), retailer).catch(() => null);
  const fallback = other && parseProduct(other, source?.size, pin);
  if (fallback && (!observed || (source ? compareIdentity(source, fallback.identity) === "match"
    : compareIdentity(observed.identity, fallback.identity) === "match" && fallback.offer.price !== null))) return fallback;
  return observed;
}

async function readAmazon(url: string, pin: string, cached: Cache, signal: AbortSignal) {
  const key = "amazon:v2:" + listingKey(url) + ":" + pin;
  const stored = await cached.get<Observation>(key);
  if (stored) return stored;
  const [live, page] = await Promise.all([
    spidraRead(url, pin, within(signal, AMAZON_READ_MS)).catch(() => null),
    readPage(url, pin, within(signal, 7400)),
  ]);
  const source = live ?? page;
  if (!source) return null;
  if (live && page && compareIdentity(live.identity, page.identity) === "match") {
    const pagePrice = page.offer.price ?? page.offer.pagePrice;
    if (live.offer.price === null && pagePrice != null) source.offer.pagePrice = pagePrice;
    source.offer.mrp ??= page.offer.mrp;
  }
  await cached.set(key, source, 120);
  return source;
}

async function readRetailer(url: string, retailer: Retailer, source: Identity, pin: string, cached: Cache, signal: AbortSignal) {
  const product = productUrl(url, retailer);
  if (!product) return readPage(url, pin, signal, retailer, source);
  const key = "retailer:v2:" + listingKey(product) + ":" + pin + ":" + (source.size ?? "");
  const stored = await cached.get<Observation>(key);
  if (stored && compareIdentity(source, stored.identity) === "match") return stored;

  let observed: Observation | null = null;
  if (retailer === BOAT || retailer === BOMBAY) observed = await shopifyRead(url, retailer, source, within(signal, 4000)).catch(() => null);
  if (retailer === HAVELLS || retailer === BLINKIT) observed = await catalogRead(url, retailer, within(signal, 2200)).catch(() => null);
  if (retailer === MYNTRA && source.category === "watch") observed = await myntraWatchRead(url, within(signal, 1500)).catch(() => null);
  if (!observed || compareIdentity(source, observed.identity) !== "match") {
    observed = await readPage(url, pin, signal, retailer, source);
  }
  if (!observed || compareIdentity(source, observed.identity) !== "match") return null;
  if (retailer.discovered && observed.offer.price === null && observed.offer.stock === "unknown") return null;
  await cached.set(key, observed, 120);
  return observed;
}

export async function compare(url: string, signal: AbortSignal, emit: Emit, pin = PIN) {
  const cached = cache(signal);
  const source = await readAmazon(url, pin, cached, signal);
  if (!source) {
    emit({ type: "error", message: "Couldn’t read the Amazon listing. Try the link again." });
    return;
  }
  emit({ type: "source", observation: source });

  const scope = within(signal, DEADLINE_MS);
  const { identity } = source;
  const query = await productQuery(identity, scope);
  const flipkartQuery = namedEarbuds(identity)
    ? [identity.brand, identity.modelName, "earbuds", identity.colour].filter(Boolean).join(" ") : query;
  const [web, flipkart] = await Promise.all([
    search(query, scope).catch(() => null),
    search("site:" + FLIPKART.host + " " + flipkartQuery, scope).catch(() => null),
  ]);
  if (!web && !flipkart) {
    emit({ type: "error", message: "Couldn’t search for retailer listings. Try again." });
    return;
  }

  const urls = [...(web ?? []), ...(flipkart ?? []).filter(hit => retailerFromSearch(hit) === FLIPKART)];
  const seen = new Set<string>();
  const shownFlipkartItems = new Set<string>();
  await Promise.all(urls.map(async (hit, position) => {
    const retailer = retailerFromSearch(hit);
    if (!retailer) return;
    const product = productUrl(hit, retailer);
    const candidate = product ?? new URL(hit).href;
    const key = product ? listingKey(product) : candidate;
    if (seen.has(key)) return;
    seen.add(key);
    const observed = await readRetailer(candidate, retailer, source.identity, pin, cached, scope).catch(() => null);
    if (!observed) return;
    const item = retailer === FLIPKART ? new URL(observed.url).pathname.match(/\/p\/(itm[a-z0-9]+)\/?$/i)?.[1] : undefined;
    if (item && item !== "itme") {
      if (shownFlipkartItems.has(item)) return;
      shownFlipkartItems.add(item);
    }
    emit({ type: "retailer", position, result: resultFor(retailer, observed, source.identity) });
  }));
}
