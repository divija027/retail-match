import { cache, type Cache } from "./cache.ts";
import {
  AMAZON_READ_MS, amazonUrl, BIGBASKET, BLINKIT, BOAT, BOMBAY, CASIO, compareIdentity, DEADLINE_MS, EXTRA_STORES, FLIPKART, HAVELLS,
  listingKey, MYNTRA, normalized, PIN, productUrl, resultFor, retailerFromSearch, retailersFor, ZEPTO,
  type CompareEvent, type Identity, type ListingLink, type Observation, type Result, type Retailer,
} from "./domain.ts";
import { enrich, rank } from "./models.ts";
import { indexedAmazonProduct, modelFromTitle, parseIdentity, parseProduct, type ProductPage } from "./parse.ts";
import { catalogRead, fireRead, myntraWatchRead, search, shopifyRead, tinyRead, within, type SearchHit } from "./providers.ts";
import { spidraRead } from "./spidra.ts";

const timeLeft = (end: number) => end - Date.now();
type Emit = (event: CompareEvent) => void;

function isComplete(identity: Identity) {
  return compareIdentity(identity, identity) === "match";
}

function canDiscover(identity: Identity) {
  return isComplete(identity) || !!(identity.brand && identity.modelName);
}

function matchCode(source: Identity) {
  return source.productCode?.replace(/^0+(?=\d{8,}$)/, "") ?? source.modelName ?? source.model;
}

function searchTerms(source: Identity) {
  const code = matchCode(source)?.replace(/["\r\n]/g, "") ?? "";
  const title = source.name.replace(/^buy\s+/i, "").split(/[|:]/)[0].slice(0, 110);
  const variant = [source.screen ? source.screen + " inch" : null,
    source.ram ? source.ram + "GB RAM" : null, source.storage ? source.storage + "GB" : null,
    source.colour].filter(Boolean).join(" ");
  const exact = code ? '"' + code + '"' : title;
  return { exact, title, alternate: [title, code, variant].filter(Boolean).join(" ").slice(0, 220) };
}

function similarQuery(source: Identity) {
  const family = normalized(source.brand ?? "") === "boat" && source.model?.match(/^Airdopes\s+(?:Plus|Ultra|Pro|Supreme)\b/i)?.[0];
  if (family) return "boAt \"" + family + "\" earbuds";
  const title = source.name.split(/[|:]/)[0].split(/\s+/)
    .filter(word => normalized(word.replace(/[^a-z0-9-]/gi, "")) !== normalized(source.model ?? ""))
    .join(" ").replace(/\b\d+(?:\s+in\s+\d+)?\b/g, "");
  return title.trim().slice(0, 90);
}

async function observe(url: string, cached: Cache, signal: AbortSignal, end: number, pin: string, retailer?: Retailer, size?: string | null, watchPage = false) {
  const key = "offer:v6:" + listingKey(url) + ":" + pin + ":" + (size ?? "");
  const stored = await cached.get<Observation>(key);
  if (stored) return stored;
  const fireFirst = retailer === CASIO || (watchPage && !!process.env.FIRECRAWL_API_KEY);
  let page: ProductPage | null = await (fireFirst ? fireRead(url, within(signal, 4800), retailer, watchPage ? 120_000 : undefined)
    : tinyRead(url, within(signal, 4100), retailer)).catch(() => null);
  let observation = page ? parseProduct(page, size, pin) : null;
  if (retailer !== CASIO && (retailer || !process.env.SPIDRA_API_KEY)
    && (!observation || !isComplete(observation.identity) || (observation.identity.category === "watch" && observation.offer.price === null))
    && timeLeft(end) > 2600 && process.env.FIRECRAWL_API_KEY) {
    const fallback = await (fireFirst ? tinyRead : fireRead)(url, within(signal, fireFirst ? 2600 : 2300), retailer).catch(() => null);
    const parsed = fallback ? parseProduct(fallback, size, pin) : null;
    if (parsed && (!observation || (isComplete(parsed.identity)
      && (observation.offer.price === null || parsed.offer.price !== null || !isComplete(observation.identity))))) {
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
      !retailer ? cached.set("identity:v5:" + listingKey(url), observation.identity, 86_400) : Promise.resolve(),
    ]);
  }
  return observation;
}

async function amazonIndex(url: string, signal: AbortSignal) {
  const direct = url.split("?")[0];
  const asin = direct.split("/").at(-1);
  const abort = new AbortController();
  const budget = within(AbortSignal.any([signal, abort.signal]), 6200);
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

function indexedWatch(hit: SearchHit) {
  const path = URL.parse(hit.url)?.pathname ?? "";
  const facts = productUrl(hit.url, CASIO) ? ["Brand: Casio", "Product Type: Watch"]
    : /^\/watches\//i.test(path) && !/\b(?:guard|protector|replacement)\b/i.test(hit.title) ? ["Product Type: Watch"] : [];
  return parseIdentity(hit.title, facts);
}

function conflictingTitle(hit: SearchHit, source: Identity) {
  if (source.category === "watch") {
    const candidate = indexedWatch(hit);
    return candidate.category !== "watch" || compareIdentity(source, candidate) === "mismatch";
  }
  if (source.modelName) {
    const candidate = parseIdentity(hit.title, []);
    candidate.colour ??= URL.parse(hit.url)?.pathname.match(/-(black|blue|green|red|gr[ae]y|white)(?=\/|$)/i)?.[1] ?? null;
    return (!source.colour && !!candidate.colour) || compareIdentity(source, candidate) === "mismatch";
  }
  if (!source.model || !["boat", "havells"].includes(normalized(source.brand ?? ""))) return false;
  const model = modelFromTitle(hit.title, null);
  return !!model && normalized(model) !== normalized(source.model);
}

function modelListing(hit: SearchHit, source: Identity, retailer: Retailer): ListingLink | undefined {
  if (retailer.discovered) return;
  const title = hit.title.trim();
  if (source.category === "watch") {
    const candidate = indexedWatch(hit);
    const match = compareIdentity(source, candidate);
    if (match === "match" || (retailer === CASIO && candidate.model && source.model && match !== "mismatch")) {
      return { title: title.slice(0, 200), url: hit.url };
    }
    return;
  }
  const branded = !source.brand || (retailer === HAVELLS && normalized(source.brand) === "havells") || retailer === BOMBAY
    || exactSnippet({ ...hit, snippet: "" }, source.brand);
  const parts = new URL(hit.url).pathname.split("/");
  const slug = retailer === ZEPTO ? parts[2]?.replace(/-/g, " ") ?? ""
    : retailer === FLIPKART ? parts.slice(0, -2).join(" ").replace(/-/g, " ") : "";
  if (branded && exactSnippet({ ...hit, snippet: slug }, source.modelName ?? source.model ?? matchCode(source)) && !conflictingTitle(hit, source)) {
    return { title: title.slice(0, 200), url: hit.url };
  }
}

async function similarOnFlipkart(source: Identity, hits: SearchHit[], cached: Cache, signal: AbortSignal, end: number) {
  const remaining = timeLeft(end);
  const query = similarQuery(source);
  const more = query && remaining > 700
    ? await search("site:flipkart.com " + query, within(signal, Math.min(3600, remaining))).catch(() => []) : [];
  const words = new Set(normalized(query).match(/[a-z]{4,}/g) ?? []);
  if (source.brand) for (const word of normalized(source.brand).split(" ")) words.delete(word);
  const candidates = collection([...more, ...hits], FLIPKART, new Set()).filter(hit => {
    if (source.category === "watch" && (indexedWatch(hit).category !== "watch" || modelListing(hit, source, FLIPKART))) return false;
    if (exactSnippet({ ...hit, snippet: "" }, source.modelName ?? source.model ?? matchCode(source))) return false;
    const common = new Set((normalized(hit.title.split(/price in india| - buy/i)[0]).match(/[a-z]{4,}/g) ?? [])
      .filter(word => words.has(word)));
    return common.size >= Math.min(words.size, 2) && common.size > 0;
  }).slice(0, 6);
  const budget = timeLeft(end);
  const ranked = budget > 850 ? await rank(source, candidates, cached, within(signal, Math.min(1100, budget))) : candidates;
  const seen = new Set<string>();
  return ranked.flatMap(hit => {
    const title = hit.title.split(/price in india| - buy/i)[0].trim();
    const key = normalized(modelFromTitle(title, source.category) ?? title);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ title: title.slice(0, 180), url: hit.url }];
  }).slice(0, 3);
}

async function checkBatch(hits: SearchHit[], retailer: Retailer, source: Identity, cached: Cache, signal: AbortSignal, end: number, pin: string) {
  let best: Result | undefined;
  let possible: Result | undefined;
  await Promise.all(hits.map(async hit => {
    const catalog = retailer === HAVELLS || retailer === BLINKIT;
    const watchPage = source.category === "watch" && (retailer === MYNTRA || retailer === FLIPKART);
    const read = () => observe(hit.url, cached, signal, end, pin, retailer, source.size, watchPage);
    const observation = await (retailer === BOAT || retailer === BOMBAY
      ? shopifyRead(hit.url, retailer, source, within(signal, 5000))
      : watchPage && retailer === MYNTRA ? myntraWatchRead(hit.url, within(signal, 1600)).catch(() => null).then(found => found ?? read())
      : catalog ? catalogRead(hit.url, retailer, within(signal, 2900)).catch(() => null)
        .then(found => found ?? read())
      : read()).catch(() => null);
    if (!observation || (retailer.discovered && (observation.offer.price === null || observation.offer.stock === "unknown"))) return;
    const match = compareIdentity(source, observation.identity);
    if (match === "unknown") {
      if (catalog && source.model && normalized(source.model) === normalized(observation.identity.model ?? "")) {
        possible = { retailer, observation, status: "unverified", reason: "Model listed. Exact variant and delivery to this PIN are unverified." };
      }
    }
    if (match === "match") {
      const result = resultFor(retailer, observation, source);
      if (!best || (best.status === "unverified" && result.status !== "unverified")
        || (result.status === "in_stock" && best.status !== "in_stock")
        || (result.status === best.status && best.observation?.offer.price === null && observation.offer.price !== null)) best = result;
    }
  }));
  return { best, possible };
}

async function lookup(retailer: Retailer, source: Identity, cached: Cache, signal: AbortSignal, end: number, pin: string): Promise<Result> {
  const unresolved = { retailer, status: "unverified", reason: "Couldn’t confirm the listing or purchase details within this check." } satisfies Result;
  const { exact, alternate } = searchTerms(source);
  const code = matchCode(source);
  const searchSignal = within(signal, 4800);
  const seen = new Set<string>();
  const brandedExact = retailer === BOMBAY ? exact : [source.brand, exact].filter(Boolean).join(" ");
  const other = source.watchCode ? [source.brand, '"' + source.watchCode + '"'].filter(Boolean).join(" ") : alternate;
  const branches = [brandedExact, other].map(query =>
    search("site:" + retailer.host + " " + query, searchSignal).then(hits => collection(hits, retailer, new Set())));
  const [a, b] = await Promise.allSettled(branches);
  const exactHits = a.status === "fulfilled" ? a.value : [];
  const alternateHits = b.status === "fulfilled" ? b.value : [];
  const all = collection([...exactHits.slice(0, 5), ...alternateHits.slice(0, 5)], retailer, seen);
  const hits = all.filter(hit => !conflictingTitle(hit, source))
    .sort((left, right) => Number(!!modelListing(right, source, retailer)) - Number(!!modelListing(left, source, retailer))
      || Number(exactSnippet(right, code)) - Number(exactSnippet(left, code)));
  const lead = hits[0];
  let candidates = hits;
  const explicit = lead && exactSnippet(lead, code);
  const indexed = hits.map(hit => modelListing(hit, source, retailer)).find(Boolean);
  const alternatives = retailer === FLIPKART && !indexed
    ? similarOnFlipkart(source, all, cached, signal, end).catch(() => []) : Promise.resolve([]);
  const rankingBudget = timeLeft(end) - 3700;
  if (!explicit && !indexed && rankingBudget >= 900) candidates = await rank(source, hits, cached, within(signal, rankingBudget));
  const first = await checkBatch(candidates.slice(0, 2), retailer, source, cached, signal, end, pin);
  if (first.best) return first.best;
  if (indexed) return { ...unresolved, listing: indexed, reason: "Exact variant, live price and delivery are unverified." };
  const canFinish = timeLeft(end) > 850 && !signal.aborted;
  const later = canFinish && await checkBatch(candidates.slice(2, 4), retailer, source, cached, signal, end, pin);
  if (later && later.best) return later.best;
  const complete = canFinish && a.status === "fulfilled" && b.status === "fulfilled"
    && !hits.some(hit => exactSnippet(hit, code));
  const result: Result = complete ? { retailer, status: "not_listed", reason: "No exact match found in the retailer searches." } : unresolved;
  const similar = await alternatives;
  return similar.length ? { ...result, similar } : result;
}

async function extras(source: Identity, primary: Retailer[], cached: Cache, signal: AbortSignal, end: number, pin: string, emit: (result: Result) => void) {
  const { exact, title } = searchTerms(source);
  const stores = new Set(primary.map(store => store.host));
  const brand = source.brand ?? "";
  const brandStore = normalized(brand) === "bombay shaving company" ? BOMBAY
    : normalized(brand) === "casio" && source.category === "watch" ? CASIO
    : normalized(brand) === "boat" ? BOAT : normalized(brand) === "havells" ? HAVELLS : normalized(brand) === "samsung"
    ? EXTRA_STORES.find(store => store.host === "samsung.com") : undefined;
  const modelSlug = source.model && normalized(source.model).match(/^airdopes\s+[a-z0-9 ]+$/i)?.[0].replace(/ /g, "-");
  const guess = brandStore === BOAT && modelSlug ? "https://www.boat-lifestyle.com/products/boat-" + modelSlug : null;
  const direct = guess ? checkBatch([{ url: guess, title: source.model ?? "", snippet: "" }], BOAT, source, cached, signal, end, pin)
    .then(({ best }) => {
      if (best) emit({ ...best, extra: true });
      return best;
    }) : Promise.resolve(undefined);
  const scope = within(signal, 7400);
  const openQueries = new Set([
    [exact, brand, "India"].filter(Boolean).join(" "),
    [title, "India"].filter(Boolean).join(" "),
  ]);
  if (source.watchCode) openQueries.add([brand, '"' + source.watchCode + '"', "watch India"].join(" "));
  const branches = [...openQueries].map(query => search(query, scope, 30));
  if (brandStore) {
    const brandQuery = brandStore === CASIO && source.watchCode ? '"' + source.watchCode + '" watch' : exact;
    branches.unshift(search("site:" + brandStore.host + " " + brandQuery, scope));
  }
  const preferred = brandStore === HAVELLS ? [HAVELLS, ZEPTO, BLINKIT]
    : brandStore ? [brandStore, BIGBASKET] : [BIGBASKET];
  if (brandStore === HAVELLS) {
    for (const retailer of [ZEPTO, BLINKIT]) branches.push(search("site:" + retailer.host + " " + exact, scope));
  }
  const hits = (await Promise.allSettled(branches)).flatMap(branch => branch.status === "fulfilled" ? branch.value : []);
  if (brandStore === BOMBAY && timeLeft(end) > 2300 && !hits.some(hit =>
    productUrl(hit.url, BIGBASKET) && modelListing(hit, source, BIGBASKET))) {
    hits.push(...await search("site:" + BIGBASKET.host + " " + exact + " " + brand, within(signal, 2000)).catch(() => []));
  }
  const code = matchCode(source);
  const groups = new Map<string, { retailer: Retailer; candidates: SearchHit[] }>();
  const seen = new Set<string>();
  for (const hit of hits) {
    if (conflictingTitle(hit, source)) continue;
    const retailer = retailerFromSearch(hit.url);
    if (!retailer || stores.has(retailer.host)) continue;
    if (retailer.discovered && (!source.brand || !exactSnippet(hit, source.brand) || !exactSnippet(hit, code))) continue;
    if (guess && retailer === BOAT && listingKey(hit.url) === listingKey(guess)) continue;
    const candidates = collection([hit], retailer, seen);
    if (candidates.length) groups.set(retailer.host, { retailer, candidates: [...(groups.get(retailer.host)?.candidates ?? []), ...candidates] });
  }
  const confirmed = await direct;
  if (confirmed) groups.delete(BOAT.host);
  const chosen = [...groups.values()].sort((a, b) => Number(preferred.includes(b.retailer)) - Number(preferred.includes(a.retailer))
    || Number(b.candidates.some(hit => exactSnippet(hit, code))) - Number(a.candidates.some(hit => exactSnippet(hit, code)))
    || Number(!!a.retailer.discovered) - Number(!!b.retailer.discovered)).slice(0, confirmed ? 2 : 3);
  await Promise.all(chosen.map(async ({ retailer, candidates }) => {
    if (timeLeft(end) < 900 || signal.aborted) return;
    candidates.sort((a, b) => Number(!!modelListing(b, source, retailer)) - Number(!!modelListing(a, source, retailer))
      || Number(exactSnippet(b, code)) - Number(exactSnippet(a, code)));
    const budget = timeLeft(end) - 3500;
    const ordered = !modelListing(candidates[0], source, retailer) && !exactSnippet(candidates[0], code) && budget >= 900
      ? await rank(source, candidates.slice(0, 4), cached, within(signal, budget)) : candidates;
    const { best, possible } = await checkBatch(ordered.slice(0, 2), retailer, source, cached, signal, end, pin);
    const listing = ordered.map(hit => modelListing(hit, source, retailer)).find(Boolean);
    const result = best ?? possible ?? (listing ? { retailer, listing, status: "unverified" as const,
      reason: "Model listed. Exact variant, live price and delivery are unverified." } : null);
    if (result) emit({ ...result, extra: true });
  }));
}

async function checkRetailers(source: Observation, only: string | undefined, cached: Cache, signal: AbortSignal, end: number, pin: string, emit: (result: Result) => void) {
  const retailers = retailersFor(source.identity.category);
  const targets = retailers.filter(store => !only || store.host === only);
  if (!canDiscover(source.identity)) {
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
  const known = await cached.get<Identity>("identity:v5:" + listingKey(url));
  if (known && compareIdentity(known, source.identity) !== "mismatch") source.identity = known;
  return source;
}

export async function compare(url: string, only: string | undefined, signal: AbortSignal, end: number, emit: Emit, pin = PIN) {
  const cached = cache(signal);
  const key = "spidra:v3:" + listingKey(url) + ":" + pin;
  const stored = process.env.SPIDRA_API_KEY ? await cached.get<Observation>(key) : undefined;
  const read = new AbortController();
  const scope = AbortSignal.any([signal, read.signal]);
  const live = stored ? Promise.resolve(stored) : spidraRead(url, pin, within(signal, AMAZON_READ_MS)).catch(() => null)
    .then(async observation => {
      if (observation) await cached.set(key, observation, 120);
      return observation;
    });
  const needsPagePrice = (observation: Observation) => observation.identity.category === "watch"
    && observation.offer.price === null && observation.offer.pagePrice === undefined;
  const quick = stored && !needsPagePrice(stored) ? Promise.resolve(null) : fastAmazon(url, pin, cached, scope, end).catch(() => null);
  const source = await Promise.race([live.then(item => item ?? quick), quick.then(item => item ?? live)]);
  if (!source) {
    emit({ type: "error", message: "Amazon returned a page without product details. Try the link again." });
    return;
  }
  if (!needsPagePrice(source)) read.abort();
  const show = (observation: Observation, resetRetailers?: boolean) =>
    emit({ type: "source", observation, retailers: retailersFor(observation.identity.category), resetRetailers });
  const publish = (result: Result, observation: Observation) => {
    if (observation.evidence && result.status !== "not_listed") {
      emit({ type: "retailer", result: { ...result, status: "unverified",
      reason: result.observation ? "Possible match. The Amazon variant is unverified."
        : result.listing ? result.reason : "The Amazon listing didn’t provide enough detail to verify the same product here." } });
      return;
    }
    if (result.observation) {
      const match = compareIdentity(observation.identity, result.observation.identity);
      if (match === "mismatch") {
        if (!result.extra) emit({ type: "retailer", result: { retailer: result.retailer, status: "unverified",
          reason: "The candidate lists a different variant." } });
        return;
      }
      if (match === "unknown") {
        emit({ type: "retailer", result: { retailer: result.retailer, status: "unverified", extra: result.extra,
          listing: { url: result.observation.url, title: result.observation.identity.name, price: result.observation.offer.price ?? undefined },
          reason: "Model listed. Exact variant and delivery to this PIN are unverified." } });
        return;
      }
      result = { ...resultFor(result.retailer, result.observation, observation.identity), extra: result.extra };
    }
    emit({ type: "retailer", result });
  };
  show(source);
  if (!process.env.SPIDRA_API_KEY || (stored && !needsPagePrice(stored))) {
    await checkRetailers(source, only, cached, signal, end, pin, result => publish(result, source));
    return;
  }
  const early = new AbortController();
  const buffered: Result[] = [];
  let approved: Observation | undefined;
  const task = canDiscover(source.identity)
    ? checkRetailers(source, only, cached, AbortSignal.any([signal, early.signal]), end, pin, result => {
      if (early.signal.aborted) return;
      if (approved) {
        publish(result, approved);
        return;
      }
      buffered.push(result);
        if (result.observation || result.listing) emit({ type: "retailer", result: {
        ...result, status: "unverified", reason: "Retailer variant found. Checking the Amazon listing.",
      } });
    }) : null;
  let verified = await live ?? source;
  if (needsPagePrice(verified)) {
    let page = verified === source ? await quick : source;
    if (page?.offer.price == null && page?.offer.pagePrice === undefined && timeLeft(end) > 2500) {
      const fallback = await fireRead(url, within(signal, 2300)).catch(() => null);
      if (fallback) page = parseProduct(fallback, undefined, pin);
    }
    const pagePrice = page?.offer.price ?? page?.offer.pagePrice;
    if (page && pagePrice !== undefined && page !== verified && compareIdentity(verified.identity, page.identity) === "match") {
      verified = { ...verified, offer: { ...verified.offer, pagePrice, mrp: verified.offer.mrp ?? page.offer.mrp } };
      await cached.set(key, verified, 120);
    }
  }
  read.abort();
  const relation = compareIdentity(source.identity, verified.identity);
  const sameModel = source.identity.model && source.identity.model === verified.identity.model
    && source.identity.category === verified.identity.category
    && normalized(source.identity.brand ?? "") === normalized(verified.identity.brand ?? "");
  const canReuse = task && (verified === source || relation === "match" || (relation === "unknown" && sameModel));
  if (!canReuse) early.abort();
  if (verified !== source) show(verified, !!task && relation !== "match");
  if (canReuse) {
    approved = verified;
    for (const result of buffered) publish(result, verified);
    const needsBrandRefresh = !only && verified.identity.modelName && source.identity.model === verified.identity.modelName
      && verified.identity.model && verified.identity.model !== verified.identity.modelName
      && normalized(verified.identity.brand ?? "") === normalized(BOMBAY.name);
    const deadline = Math.min(end, Date.now() + DEADLINE_MS);
    const official = needsBrandRefresh && timeLeft(deadline) > 900
      ? lookup(BOMBAY, verified.identity, cached, within(signal, timeLeft(deadline)), deadline, pin).catch(() => null)
      : null;
    await task;
    const refreshed = await official;
    if (refreshed?.observation) publish({ ...refreshed, extra: true }, verified);
  } else {
    await checkRetailers(verified, only, cached, signal, end, pin, result => publish(result, verified));
  }
}
