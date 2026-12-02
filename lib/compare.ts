import { cache, type Cache } from "./cache.ts";
import {
  amazonUrl, compareIdentity, EXTRA_STORES, listingKey, normalized, productUrl, resultFor, retailersFor,
  type CompareEvent, type Identity, type Observation, type Result, type Retailer,
} from "./domain.ts";
import { enrich, rank } from "./models.ts";
import { indexedAmazonProduct, parseProduct, type ProductPage } from "./parse.ts";
import { fireRead, search, tinyRead, within, type SearchHit } from "./providers.ts";

const timeLeft = (end: number) => end - Date.now();
type Emit = (event: CompareEvent) => void;

function isComplete(identity: Identity) {
  return compareIdentity(identity, identity) === "match";
}

function matchCode(source: Identity) {
  return source.productCode?.replace(/^0+(?=\d{8,}$)/, "") ?? source.model;
}

function searchTerms(source: Identity) {
  const code = matchCode(source)?.replace(/["\r\n]/g, "") ?? "";
  const title = source.name.replace(/^buy\s+/i, "").split(/[|:]/)[0].slice(0, 110);
  const variant = [source.screen ? source.screen + " inch" : null,
    source.ram ? source.ram + "GB RAM" : null, source.storage ? source.storage + "GB" : null,
    source.colour].filter(Boolean).join(" ");
  const exact = code ? '"' + code + '"' : title;
  return { exact, alternate: [title, code, variant].filter(Boolean).join(" ").slice(0, 220) };
}

async function observe(url: string, cached: Cache, signal: AbortSignal, end: number, retailer?: Retailer, size?: string | null) {
  const key = "offer:v2:" + listingKey(url) + ":400001:" + (size ?? "");
  const stored = await cached.get<Observation>(key);
  if (stored) return stored;
  let page: ProductPage | null = await tinyRead(url, within(signal, 4100), retailer).catch(() => null);
  let observation = page ? parseProduct(page, size) : null;
  if ((!observation || !isComplete(observation.identity)) && timeLeft(end) > 2600 && process.env.FIRECRAWL_API_KEY) {
    const fallback = await fireRead(url, within(signal, 2300), retailer).catch(() => null);
    const parsed = fallback ? parseProduct(fallback, size) : null;
    if (parsed && (!observation || isComplete(parsed.identity))) {
      observation = parsed;
      page = fallback;
    }
  }
  if (!observation || !page) return null;
  if (!isComplete(observation.identity) && timeLeft(end) > (retailer ? 3500 : 5400)) {
    observation.identity = await enrich(observation.identity, page, signal);
  }
  if (isComplete(observation.identity)) {
    await Promise.all([
      cached.set(key, observation, 120),
      !retailer ? cached.set("identity:v2:" + listingKey(url), observation.identity, 86_400) : Promise.resolve(),
    ]);
  }
  return observation;
}

async function amazonIndex(url: string, signal: AbortSignal) {
  const direct = url.split("?")[0];
  const asin = direct.split("/").at(-1);
  const abort = new AbortController();
  const budget = within(AbortSignal.any([signal, abort.signal]), 3600);
  try {
    return await Promise.any(['site:amazon.in "' + asin + '"', asin + " Amazon India"].map(async query => {
      const hits = await search(query, budget);
      for (const hit of hits) {
        if (amazonUrl(hit.url)?.split("?")[0] !== direct) continue;
        const product = indexedAmazonProduct(url, hit.title);
        if (product) return product;
      }
      throw new Error("No indexed title for this ASIN");
    }));
  } catch {
    return null;
  } finally {
    abort.abort();
  }
}

function collection(hits: SearchHit[], retailer: Retailer, seen: Set<string>): SearchHit[] {
  const candidates: SearchHit[] = [];
  for (const hit of hits) {
    const url = productUrl(hit.url, retailer);
    if (!url) continue;
    const key = listingKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ ...hit, url });
  }
  return candidates;
}

function exactSnippet(hit: SearchHit, model: string | null) {
  if (!model) return false;
  const token = normalized(model).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(?:^|[^a-z0-9-])" + token + "(?=$|[^a-z0-9-])", "i")
    .test(normalized(hit.title + " " + hit.snippet));
}

async function checkBatch(hits: SearchHit[], retailer: Retailer, source: Identity, cached: Cache, signal: AbortSignal, end: number) {
  let unknown = false;
  let best: Result | undefined;
  await Promise.all(hits.map(async hit => {
    const observation = await observe(hit.url, cached, signal, end, retailer, source.size).catch(() => null);
    if (!observation) {
      unknown = true;
      return;
    }
    const match = compareIdentity(source, observation.identity);
    if (match === "unknown") unknown = true;
    if (match === "match") {
      const result = resultFor(retailer, observation, source);
      if (!best || (best.status === "unverified" && result.status !== "unverified")
        || (result.status === "in_stock" && best.status !== "in_stock")) best = result;
    }
  }));
  return { best, unknown };
}

async function lookup(retailer: Retailer, source: Identity, cached: Cache, signal: AbortSignal, end: number): Promise<Result> {
  const unresolved = { retailer, status: "unverified", reason: "Couldn’t confirm the listing or purchase details within this check." } satisfies Result;
  const { exact, alternate } = searchTerms(source);
  const code = matchCode(source);
  const searchSignal = within(signal, 3600);
  const seen = new Set<string>();
  const branches = [exact, alternate].map(query =>
    search("site:" + retailer.host + " " + query, searchSignal).then(hits => collection(hits, retailer, new Set())));
  const [a, b] = await Promise.allSettled(branches);
  const exactHits = a.status === "fulfilled" ? a.value : [];
  const alternateHits = b.status === "fulfilled" ? b.value : [];
  const all = collection([...exactHits.slice(0, 5), ...alternateHits.slice(0, 5)], retailer, seen);
  const hits = all.sort((left, right) => Number(exactSnippet(right, code)) - Number(exactSnippet(left, code)));
  const lead = hits[0];
  if (!lead && (a.status === "rejected" || b.status === "rejected")) return unresolved;
  let candidates = hits;
  const explicit = lead && exactSnippet(lead, code);
  const rankingBudget = timeLeft(end) - 3700;
  if (!explicit && rankingBudget >= 900) candidates = await rank(source, hits, cached, within(signal, rankingBudget));
  const first = await checkBatch(candidates.slice(0, explicit ? 1 : 2), retailer, source, cached, signal, end);
  if (first.best) return first.best;
  const start = explicit ? 1 : 2;
  if (timeLeft(end) < 850 || signal.aborted) return unresolved;
  const later = await checkBatch(candidates.slice(start, 4), retailer, source, cached, signal, end);
  if (later.best) return later.best;
  const incomplete = a.status === "rejected" || b.status === "rejected" || first.unknown || later.unknown
    || exactHits.length > 5 || alternateHits.length > 5 || candidates.length > 4;
  if (incomplete) return unresolved;
  return { retailer, status: "not_listed", reason: "No exact product found in the completed retailer searches." };
}

async function extras(source: Identity, primary: Retailer[], cached: Cache, signal: AbortSignal, end: number, emit: Emit) {
  const { exact } = searchTerms(source);
  const stores = new Set(primary.map(store => store.host));
  const brand = source.category ? "" : source.brand ?? "";
  const excluded = Array.from(stores, host => "-site:" + host).join(" ");
  const hits = await search([exact, brand, "buy -site:amazon.in", excluded].filter(Boolean).join(" "), within(signal, 3000), true);
  const chosen: { hit: SearchHit; retailer: Retailer }[] = [];
  for (const hit of hits) {
    const retailer = EXTRA_STORES.find(store => productUrl(hit.url, store));
    if (!retailer || stores.has(retailer.host)) continue;
    chosen.push({ hit, retailer });
    stores.add(retailer.host);
    if (chosen.length === 2) break;
  }
  await Promise.all(chosen.map(async ({ hit, retailer }) => {
    const url = productUrl(hit.url, retailer);
    if (!url || timeLeft(end) < 1100) return;
    const observed = await observe(url, cached, within(signal, 3600), end, retailer).catch(() => null);
    if (observed && compareIdentity(source, observed.identity) === "match") {
      emit({ type: "retailer", result: { ...resultFor(retailer, observed, source), extra: true } });
    }
  }));
}

export async function compare(url: string, only: string | undefined, signal: AbortSignal, end: number, emit: Emit) {
  const cached = cache(signal);
  const source = await observe(url, cached, signal, end)
    ?? (timeLeft(end) > 700 ? await amazonIndex(url, signal) : null);
  if (!source) {
    emit({ type: "error", message: "Amazon returned a page without product details. Try the link again." });
    return;
  }
  const knownIdentity = source.evidence || isComplete(source.identity) ? undefined
    : await cached.get<Identity>("identity:v2:" + listingKey(url));
  if (knownIdentity && compareIdentity(knownIdentity, source.identity) !== "mismatch") source.identity = knownIdentity;
  const retailers = retailersFor(source.identity.category);
  emit({ type: "source", observation: source, retailers });
  if (source.evidence || !isComplete(source.identity)) {
    for (const retailer of retailers.filter(store => !only || store.host === only)) {
      emit({ type: "retailer", result: { retailer, status: "unverified",
        reason: "The Amazon listing didn’t provide enough detail to verify the same product here." } });
    }
    return;
  }
  const tasks = retailers.filter(store => !only || store.host === only).map(async retailer => {
    const result = await lookup(retailer, source.identity, cached, signal, end).catch(() => ({
      retailer, status: "unverified" as const, reason: "The retailer check did not finish. Try again.",
    }));
    emit({ type: "retailer", result });
  });
  if (!only) tasks.push(extras(source.identity, retailers, cached, signal, end, emit).catch(() => {}));
  await Promise.allSettled(tasks);
}
