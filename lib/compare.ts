import { cache, type Cache } from "./cache.ts";
import {
  AMAZON_READ_MS, amazonUrl, BOAT, compareIdentity, DEADLINE_MS, EXTRA_STORES, listingKey, normalized, PIN, productUrl, resultFor, retailersFor,
  type CompareEvent, type Identity, type Observation, type Result, type Retailer,
} from "./domain.ts";
import { enrich, rank } from "./models.ts";
import { indexedAmazonProduct, modelFromTitle, parseProduct, type ProductPage } from "./parse.ts";
import { boatRead, fireRead, search, tinyRead, within, type SearchHit } from "./providers.ts";
import { spidraRead } from "./spidra.ts";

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

async function observe(url: string, cached: Cache, signal: AbortSignal, end: number, pin: string, retailer?: Retailer, size?: string | null) {
  const key = "offer:v3:" + listingKey(url) + ":" + pin + ":" + (size ?? "");
  const stored = await cached.get<Observation>(key);
  if (stored) return stored;
  let page: ProductPage | null = await tinyRead(url, within(signal, 4100), retailer).catch(() => null);
  let observation = page ? parseProduct(page, size, pin) : null;
  if ((!observation || !isComplete(observation.identity)) && timeLeft(end) > 2600 && process.env.FIRECRAWL_API_KEY) {
    const fallback = await fireRead(url, within(signal, 2300), retailer).catch(() => null);
    const parsed = fallback ? parseProduct(fallback, size, pin) : null;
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
      !retailer ? cached.set("identity:v3:" + listingKey(url), observation.identity, 86_400) : Promise.resolve(),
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

function conflictingTitle(hit: SearchHit, source: Identity) {
  if (!source.model || normalized(source.brand ?? "") !== "boat") return false;
  const model = modelFromTitle(hit.title, null);
  return !!model && normalized(model) !== normalized(source.model);
}

async function checkBatch(hits: SearchHit[], retailer: Retailer, source: Identity, cached: Cache, signal: AbortSignal, end: number, pin: string) {
  let unknown = false;
  let best: Result | undefined;
  await Promise.all(hits.map(async hit => {
    const observation = await (retailer === BOAT
      ? boatRead(hit.url, source, within(signal, 5000))
      : observe(hit.url, cached, signal, end, pin, retailer, source.size)).catch(() => null);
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

async function lookup(retailer: Retailer, source: Identity, cached: Cache, signal: AbortSignal, end: number, pin: string): Promise<Result> {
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
  const hits = all.filter(hit => !conflictingTitle(hit, source))
    .sort((left, right) => Number(exactSnippet(right, code)) - Number(exactSnippet(left, code)));
  const lead = hits[0];
  if (!lead && (a.status === "rejected" || b.status === "rejected")) return unresolved;
  let candidates = hits;
  const explicit = lead && exactSnippet(lead, code);
  const rankingBudget = timeLeft(end) - 3700;
  if (!explicit && rankingBudget >= 900) candidates = await rank(source, hits, cached, within(signal, rankingBudget));
  const first = await checkBatch(candidates.slice(0, explicit ? 1 : 2), retailer, source, cached, signal, end, pin);
  if (first.best) return first.best;
  const start = explicit ? 1 : 2;
  if (timeLeft(end) < 850 || signal.aborted) return unresolved;
  const later = await checkBatch(candidates.slice(start, 4), retailer, source, cached, signal, end, pin);
  if (later.best) return later.best;
  const incomplete = a.status === "rejected" || b.status === "rejected" || first.unknown || later.unknown
    || exactHits.length > 5 || alternateHits.length > 5 || candidates.length > 4;
  if (incomplete) return unresolved;
  return { retailer, status: "not_listed", reason: "No exact product found in the completed retailer searches." };
}

async function extras(source: Identity, primary: Retailer[], cached: Cache, signal: AbortSignal, end: number, pin: string, emit: (result: Result) => void) {
  const { exact } = searchTerms(source);
  const stores = new Set(primary.map(store => store.host));
  const brand = source.brand ?? "";
  const excluded = Array.from(stores, host => "-site:" + host).join(" ");
  const brandStore = normalized(brand) === "boat" ? BOAT : normalized(brand) === "samsung"
    ? EXTRA_STORES.find(store => store.host === "samsung.com") : undefined;
  const modelSlug = source.model && normalized(source.model).match(/^airdopes\s+[a-z0-9 ]+$/i)?.[0].replace(/ /g, "-");
  const guess = brandStore === BOAT && modelSlug ? "https://www.boat-lifestyle.com/products/boat-" + modelSlug : null;
  const direct = guess ? checkBatch([{ url: guess, title: source.model ?? "", snippet: "" }], BOAT, source, cached, signal, end, pin)
    .then(({ best }) => {
      if (best) emit({ ...best, extra: true });
      return best;
    }) : Promise.resolve(undefined);
  const scope = within(signal, 3600);
  const branches = [search([exact, brand, "buy -site:amazon.in", excluded].filter(Boolean).join(" "), scope, true)];
  if (brandStore) branches.unshift(search("site:" + brandStore.host + " " + exact, scope, true));
  const hits = (await Promise.allSettled(branches)).flatMap(branch => branch.status === "fulfilled" ? branch.value : []);
  const code = matchCode(source);
  const groups = new Map<Retailer, SearchHit[]>();
  const seen = new Set<string>();
  for (const hit of hits) {
    if (conflictingTitle(hit, source)) continue;
    const retailer = EXTRA_STORES.find(store => !stores.has(store.host) && productUrl(hit.url, store));
    if (!retailer) continue;
    if (guess && retailer === BOAT && listingKey(hit.url) === listingKey(guess)) continue;
    const candidates = collection([hit], retailer, seen);
    if (candidates.length) groups.set(retailer, [...(groups.get(retailer) ?? []), ...candidates]);
  }
  const confirmed = await direct;
  if (confirmed) groups.delete(BOAT);
  const chosen = [...groups].sort(([left, a], [right, b]) => Number(right === brandStore) - Number(left === brandStore)
    || Number(b.some(hit => exactSnippet(hit, code))) - Number(a.some(hit => exactSnippet(hit, code)))).slice(0, confirmed ? 1 : 2);
  await Promise.all(chosen.map(async ([retailer, candidates]) => {
    if (timeLeft(end) < 900 || signal.aborted) return;
    candidates.sort((a, b) => Number(exactSnippet(b, code)) - Number(exactSnippet(a, code)));
    const budget = timeLeft(end) - 3500;
    const ordered = !exactSnippet(candidates[0], code) && budget >= 900
      ? await rank(source, candidates.slice(0, 4), cached, within(signal, budget)) : candidates;
    const { best } = await checkBatch(ordered.slice(0, 2), retailer, source, cached, signal, end, pin);
    if (best) emit({ ...best, extra: true });
  }));
}

async function checkRetailers(source: Observation, only: string | undefined, cached: Cache, signal: AbortSignal, end: number, pin: string, emit: (result: Result) => void) {
  const retailers = retailersFor(source.identity.category);
  const targets = retailers.filter(store => !only || store.host === only);
  if (!isComplete(source.identity)) {
    for (const retailer of targets) {
      emit({ retailer, status: "unverified", reason: "The Amazon listing didn’t provide enough detail to verify the same product here." });
    }
    return;
  }
  const deadline = Math.min(end, Date.now() + DEADLINE_MS);
  const budget = within(signal, Math.max(1, timeLeft(deadline)));
  const tasks = targets.map(async retailer => {
    const result = await lookup(retailer, source.identity, cached, budget, deadline, pin).catch(() => ({
      retailer, status: "unverified" as const, reason: "The retailer check did not finish. Try again.",
    }));
    emit(result);
  });
  if (!only) tasks.push(extras(source.identity, retailers, cached, budget, deadline, pin, emit).catch(() => {}));
  await Promise.allSettled(tasks);
}

async function fastAmazon(url: string, pin: string, cached: Cache, signal: AbortSignal, end: number) {
  const source = await observe(url, cached, signal, end, pin)
    ?? (timeLeft(end) > 700 ? await amazonIndex(url, signal) : null);
  if (!source || source.evidence || isComplete(source.identity)) return source;
  const known = await cached.get<Identity>("identity:v3:" + listingKey(url));
  if (known && compareIdentity(known, source.identity) !== "mismatch") source.identity = known;
  return source;
}

export async function compare(url: string, only: string | undefined, signal: AbortSignal, end: number, emit: Emit, pin = PIN) {
  const cached = cache(signal);
  const key = "spidra:v1:" + listingKey(url) + ":" + pin;
  const stored = process.env.SPIDRA_API_KEY ? await cached.get<Observation>(key) : undefined;
  const read = new AbortController();
  const scope = AbortSignal.any([signal, read.signal]);
  const live = stored ? Promise.resolve(stored) : spidraRead(url, pin, within(signal, AMAZON_READ_MS)).catch(() => null)
    .then(async observation => {
      if (observation) await cached.set(key, observation, 120);
      return observation;
    });
  const quick = stored ? Promise.resolve(null) : fastAmazon(url, pin, cached, scope, end).catch(() => null);
  const source = await Promise.race([live.then(item => item ?? quick), quick.then(item => item ?? live)]);
  if (!source) {
    emit({ type: "error", message: "Amazon returned a page without product details. Try the link again." });
    return;
  }
  read.abort();
  const show = (observation: Observation, resetRetailers?: boolean) =>
    emit({ type: "source", observation, retailers: retailersFor(observation.identity.category), resetRetailers });
  const publish = (result: Result, observation: Observation) =>
    emit({ type: "retailer", result: observation.evidence ? { ...result, status: "unverified",
      reason: result.observation ? "Possible match. The Amazon variant is unverified."
        : "The Amazon listing didn’t provide enough detail to verify the same product here." } : result });
  show(source);
  if (!process.env.SPIDRA_API_KEY || stored) {
    await checkRetailers(source, only, cached, signal, end, pin, result => publish(result, source));
    return;
  }
  const early = new AbortController();
  const buffered: Result[] = [];
  let approved: Observation | undefined;
  const task = isComplete(source.identity)
    ? checkRetailers(source, only, cached, AbortSignal.any([signal, early.signal]), end, pin, result => {
      if (early.signal.aborted) return;
      if (approved) {
        publish(result, approved);
        return;
      }
      buffered.push(result);
      if (result.observation) emit({ type: "retailer", result: {
        ...result, status: "unverified", reason: "Retailer variant found. Checking the Amazon listing.",
      } });
    }) : null;
  const verified = await live ?? source;
  const canReuse = task && (verified === source || compareIdentity(source.identity, verified.identity) === "match");
  if (!canReuse) early.abort();
  if (verified !== source) show(verified, !!task && !canReuse);
  if (canReuse) {
    approved = verified;
    for (const result of buffered) publish(result, verified);
    await task;
  } else {
    await checkRetailers(verified, only, cached, signal, end, pin, result => publish(result, verified));
  }
}
