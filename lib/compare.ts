import { buildSource, memory, readAmazon } from "./amazon.ts";
import type { Cache } from "./cache.ts";
import {
  asinOf, listingUrl, PLATFORM_NAME, PLATFORMS,
  type CompareEvent, type Identity, type Listing, type Platform, type PlatformResult, type Source,
} from "./domain.ts";
import { judge } from "./llm.ts";
import { colourVerdict, hardCheck, inches, squash, type Check } from "./match.ts";
import {
  candidatesFromHits, CROMA_SELECTORS, genderOf, myntraSearchUrl, parseCromaHtml, parseCromaMarkdown, parseFlipkart,
  parseFlipkartSearch, parseMyntra, parseMyntraSearch, type Candidate, type FlipkartPage,
} from "./platforms.ts";
import { contextSearch, exaSearch, fetchHtml, firecrawlHtml, firecrawlSearch, hedge, parallelSearch, tavilySearch, tinyfishFetch, within, type SearchHit } from "./providers.ts";
import type { Trace } from "./telemetry.ts";

export type Deps = { cache: Cache; trace: Trace };
type Emit = (event: CompareEvent) => void;
const DAY = 86_400, WEEK = 7 * DAY, TEN_MINUTES = 600;
// Listings read per check: Myntra pages are small and its titles generic, so it reads the most.
const SHORTLIST: Record<Platform, number> = { flipkart: 6, croma: 6, myntra: 8 };
const FLIPKART_PREFIX = { phone: "MOB", tv: "TVS", sneakers: "SHO", apparel: "TSH" } as const;
const PHONE_ACCESSORY = /\b(?:case|cover|housing|panel|tempered|protector|screen guard|charger|cable|adapter|skin)\b/i;

const couldnt = (reason: string): PlatformResult => ({ state: "couldnt_check", reason });
const resultOf = (listing: Listing): PlatformResult => listing.state === "discontinued" ? { state: "not_listed" }
  : { state: listing.state, url: listing.url, title: listing.identity.title, ...(listing.price ? { price: listing.price } : {}) };

export async function compare(amazonLink: string, signal: AbortSignal, emit: Emit, deps: Deps) {
  const started = Date.now();
  const asin = asinOf(amazonLink);
  const source = await getSource(asin, amazonLink, signal, deps);
  if (!source) {
    emit({ type: "error", message: "Couldn’t read the Amazon listing. Try again." });
    deps.trace.capture("comparison_completed", { asin, outcome: "amazon_unreadable", ms: Date.now() - started });
    return;
  }
  emit({ type: "source", source });
  const category = source.identity.category;
  if (!category) {
    emit({ type: "error", message: "This link isn’t a smartphone, TV, pair of sneakers, or T-shirt, polo or jersey." });
    deps.trace.capture("comparison_completed", { asin, outcome: "unsupported_category", ms: Date.now() - started });
    return;
  }
  const states = await Promise.all(PLATFORMS[category].map(async platform => {
    const result = colourUnknown(source.identity)
      ? couldnt("Amazon didn’t show which colour this link is, so the colour can’t be matched. Try again.")
      : await checkPlatform(platform, source, signal, deps).catch(() => couldnt("The check failed. Try again."));
    emit({ type: "platform", platform, result });
    return [platform, result.state] as const;
  }));
  deps.trace.capture("comparison_completed", { asin, category, outcome: "done", ms: Date.now() - started, ...Object.fromEntries(states) });
}

// Shoes and clothes are matched on colour: without the source's colour any match would be a guess.
const colourUnknown = (identity: Identity) => (identity.category === "sneakers" || identity.category === "apparel") && !identity.colour;

async function getSource(asin: string, url: string, signal: AbortSignal, { cache, trace }: Deps): Promise<Source | null> {
  const key = "source:v1:" + asin;
  const cached = await cache.get<Source>(key);
  if (cached) return cached;
  const page = await readAmazon(asin, within(signal, 25_000));
  if (!page) return null;
  const source = await buildSource(asin, url, page, signal, trace);
  if (source.identity.category && source.identity.brand && !colourUnknown(source.identity)) await cache.put(key, source, WEEK);
  return source;
}

async function checkPlatform(platform: Platform, source: Source, signal: AbortSignal, deps: Deps): Promise<PlatformResult> {
  const name = PLATFORM_NAME[platform];
  const matchKey = `match:v1:${platform}:${source.asin}`;
  const remembered = await deps.cache.get<{ id: string | null }>(matchKey);
  if (remembered?.id === null) return { state: "not_listed" };
  if (remembered?.id) {
    const [listing] = await readListings(platform, [remembered.id], source.identity, signal, deps.cache);
    if (listing && hardCheck(source.identity, listing.identity).ok) return resultOf(listing);
  }
  const found = await findCandidates(platform, source, signal);
  if (!found) return couldnt(signal.aborted ? "Timed out." : `Couldn’t search ${name}.`);
  const shortlist = rank(source.identity, found.lists).slice(0, SHORTLIST[platform]);
  // Flipkart: start from each listing's own default page (what a shopper opening it sees) and walk its variant chips.
  const listings = await readListings(platform, shortlist.map(c => platform === "flipkart" ? c.id.split(":")[0] : c.id), source.identity, signal, deps.cache);
  const checked = listings.flatMap(listing => listing ? [{ listing, check: hardCheck(source.identity, listing.identity) }] : []);
  const best = await choose(source.identity, checked, signal, deps.trace);
  deps.trace.capture("platform_checked", {
    asin: source.asin, platform, searches: found.searches, candidates: new Set(found.lists.flat().map(c => c.id.split(":")[0])).size, picked: best?.id ?? null,
    checks: shortlist.map((c, i) => {
      const listing = listings[i], check = listing && checked.find(x => x.listing === listing)!.check;
      return !listing || !check ? { id: c.id, title: c.title, unreadable: true }
        : { id: listing.id, title: listing.identity.title, state: listing.state, colour: listing.identity.colour, family: listing.identity.colourFamily,
          codes: listing.identity.codes, verdict: check.ok ? `ok model=${check.model} colour=${check.colour}` : check.why };
    }),
  });
  if (best) {
    await deps.cache.put(matchKey, { id: best.id }, DAY);
    return resultOf(best);
  }
  if (signal.aborted) return couldnt("Timed out.");
  if (listings.includes(null)) return couldnt(`Couldn’t open every ${name} listing.`);
  // Myntra hides sold-out colours from search, so another colour of the same model means "unknown", not "not listed".
  if (platform === "myntra" && source.identity.model && checked.some(({ listing, check }) =>
    (check.ok || check.why === "different colour") && squash(listing.identity.model ?? listing.identity.title).includes(squash(source.identity.model!)))) {
    return couldnt("Myntra lists this model only in other colours; sold-out colours are hidden from its search.");
  }
  // A failed search path might have held the listing: answer Not listed, but don't remember it for a day.
  if (found.complete) await deps.cache.put(matchKey, { id: null }, DAY);
  return { state: "not_listed" };
}

async function choose(source: Identity, checked: { listing: Listing; check: Check }[], signal: AbortSignal, trace: Trace) {
  const passing = checked.filter(c => c.check.ok);
  const order = (l: Listing) => ({ in_stock: 0, out_of_stock: 1, discontinued: 2 })[l.state];
  const certain = passing.filter(c => c.check.ok && c.check.model === "same" && c.check.colour !== "judge")
    .map(c => c.listing).sort((a, b) => order(a) - order(b));
  if (certain.length) return certain[0];
  if (!passing.length) return null;
  const verdict = await judge(source, passing.map(c => c.listing.identity), signal, trace);
  return verdict && verdict.match >= 0 ? passing[verdict.match].listing : null;
}

const BASIC_COLOUR = /\b(?:black|white|grey|gray|silver|gold|blue|navy|red|maroon|green|olive|yellow|orange|pink|purple|brown|beige|khaki|cream)\b/g;
// Plain colour words of the main colour ("Team Regal Red" → red; "TENABL/White" → none, as its main colour is the
// navy TENABL): store titles and filters use these.
const colourWords = (identity: Identity) => {
  const main = (identity.colour ?? "").split(/[/\\|,()&+]|-| and /i)[0];
  return [...new Set(`${main} ${identity.colourFamily ?? ""}`.toLowerCase().match(BASIC_COLOUR) ?? [])];
};

function searchTerms(source: Source) {
  const { brand, model, codes, category, ramGb, storageGb, screenInches, gender, colour, title } = source.identity;
  const join = (...parts: unknown[]) => parts.filter(Boolean).join(" ").replace(/['’]/g, "").replace(/[^\p{L}\p{N}.+ -]+/gu, " ").replace(/\s+/g, " ").trim();
  const unbranded = (name: string) => brand && name.toLowerCase().startsWith(brand.toLowerCase() + " ") ? name.slice(brand.length + 1) : name;
  const name = unbranded(model ?? title.split(/[|(,]/)[0]);
  const storage = storageGb && (storageGb >= 1024 ? storageGb / 1024 + "TB" : storageGb + "GB");
  const variant = category === "phone" ? [ramGb && ramGb + "GB", storage, colour]
    : category === "tv" ? [screenInches && screenInches + " inch"] : [gender, colourWords(source.identity)[0]];
  const alias = source.searchNames[0];
  // The most specific code: the store shows a part number (70491705) more often than a style (704917).
  const exact = codes.filter(code => !/[a-z]{3}/.test(code)).sort((a, b) => b.length - a.length)[0];
  return {
    exact: exact ? join(brand, exact) : null,
    full: join(brand, name, ...variant),
    alias: alias ? join(brand, unbranded(alias), ...(category === "phone" ? [] : variant)) : join(brand, name),
    codes: codes.filter(code => code.length <= 20).slice(0, 3),
    coded: codes.slice(0, 2).map(code => join(brand, code)),
  };
}

// A store's own search page, read directly; Firecrawl only when the direct read is blocked or slow.
function siteSearch(platform: "flipkart" | "myntra", query: string, signal: AbortSignal): Promise<Candidate[] | null> {
  const url = platform === "flipkart" ? "https://www.flipkart.com/search?q=" + encodeURIComponent(query) : myntraSearchUrl(query);
  const marker = platform === "flipkart" ? "window.__INITIAL_STATE__" : "window.__myx";
  const parse = platform === "flipkart" ? parseFlipkartSearch : parseMyntraSearch;
  const read = (html: string | null) => html?.includes(marker) ? parse(html) : null;
  return hedge([s => fetchHtml(url, within(s, 8000)).then(read), s => firecrawlHtml(url, within(s, 25_000), 600_000).then(read)], signal, 6000);
}

// Google-backed search finds a listing by its exact model code or name. A code lookup asks both engines, as each
// returns a different handful of the pages that carry the code; Firecrawl allows 10 a minute, so when it is
// throttled the lookup still has Context.dev's (30 a minute). A name lookup asks Context.dev and falls over to
// Firecrawl when Context.dev fails, finds no product page or is still silent after 5 s.
function googleSearch(platform: Platform, query: string, signal: AbortSignal, codes: string[], byCode: boolean): Promise<Candidate[]> {
  const site = `site:${platform}.com ${query}`;
  const context = (s: AbortSignal) => contextSearch(site, within(s, 10_000)).then(hits => candidatesFromHits(platform, hits, codes, byCode));
  const firecrawl = (s: AbortSignal) => firecrawlSearch(site, within(s, 15_000)).then(hits => candidatesFromHits(platform, hits, codes, byCode));
  if (byCode) {
    return Promise.allSettled([context(signal), firecrawl(signal)]).then(results => {
      if (results.every(r => r.status === "rejected")) throw new Error("no search provider answered");
      const found = results.flatMap(r => r.status === "fulfilled" ? r.value : []);
      return found.filter((c, i) => found.findIndex(d => d.id === c.id) === i);
    });
  }
  return hedge<Candidate[]>([s => context(s).then(found => found.length ? found : null), firecrawl], signal, 5000)
    .then(found => found ?? Promise.reject(new Error("no search provider answered")));
}

type Found = { lists: Candidate[][]; searches: string[]; complete: boolean };

async function findCandidates(platform: Platform, source: Source, signal: AbortSignal): Promise<Found | null> {
  const { full, alias, codes, coded, exact } = searchTerms(source);
  const { category, title } = source.identity;
  const domain = platform + ".com";
  const scope = within(signal, 20_000);
  const paths: [string, Promise<Candidate[] | null>][] = [];
  const web = (label: string, hits: Promise<SearchHit[]>) => paths.push([label, hits.then(found => candidatesFromHits(platform, found, codes))]);
  if (platform !== "croma") for (const q of new Set([full, alias])) paths.push(["site: " + q, siteSearch(platform, q, scope)]);
  web("tavily: " + full, tavilySearch(full, within(scope, 10_000), [domain]));
  // Parallel takes every phrasing in one request: it recalls Croma pages, Flipkart pages by code, and Myntra
  // listings that Myntra's own search ranks past its first page. Myntra pages show no model codes.
  web("parallel", parallelSearch([...new Set([full, ...(platform === "myntra" ? [] : coded), alias])], `Find the ${domain} product page for ${title}`, within(scope, 10_000), [domain]));
  // One Google-backed search per check: by model code where the store's page shows it (Croma; Flipkart TVs, whose
  // titles carry it; Flipkart apparel and shoes, whose generic titles leave out the style code), else by name.
  // When no engine knows the codes (Amazon's Levi's codes never appear on Flipkart), search by name instead.
  const byCode = codes.length > 0 && (platform === "croma" || (platform === "flipkart" && category !== "phone"));
  web("exa: " + (byCode && exact ? exact : full), exaSearch(byCode && exact ? exact : full, within(scope, 10_000), [domain]));
  const byName = () => googleSearch(platform, full, scope, codes, false);
  if (byCode) paths.push(["google: " + codes.join(" OR "), googleSearch(platform, codes.join(" OR "), scope, codes, true)
    .then(found => found.length ? found : byName())]);
  else if (platform !== "flipkart") paths.push(["google: " + full, byName()]);
  const settled = await Promise.allSettled(paths.map(([, path]) => path));
  const found = settled.map(r => r.status === "fulfilled" ? r.value : null);
  if (!found.some(Boolean)) return null;
  return { lists: found.map(r => r ?? []), searches: paths.map(([label], i) => `${label} → ${found[i]?.length ?? "failed"}`), complete: found.every(Boolean) };
}

// Model words in the title decide first (a code hit counts like a code in the title, a colour word adds a point).
// Ties, common with generic apparel titles, go to the listing the search paths together rank highest
// (reciprocal rank fusion), so one engine's order alone doesn't decide.
export function rank(source: Identity, lists: Candidate[][]): Candidate[] {
  const brand = squash(source.brand ?? "");
  const words = [...new Set([...(source.model ?? "").split(/\s+/), ...source.codes].map(squash))].filter(w => w.length > 1); // "3.0" stays one word
  const colours = colourWords(source);
  const prefix = source.category && FLIPKART_PREFIX[source.category];
  const key = (c: Candidate) => c.id.split(":")[0];
  const keep = (c: Candidate) => (!brand || squash(c.title).includes(brand) || source.codes.some(code => squash(c.title).includes(squash(code))))
    && !(c.platform === "flipkart" && prefix && c.id.includes(":") && !c.id.split(":")[1].startsWith(prefix))
    && !(source.category === "phone" && PHONE_ACCESSORY.test(c.title))
    && (() => { const g = c.gender ?? genderOf(c.title); return !source.gender || !g || g === source.gender || g === "unisex" || source.gender === "unisex"; })();
  const kept = lists.map(list => list.filter(keep));
  const unique = new Map<string, Candidate>();
  for (const c of kept.flat()) {
    const seen = unique.get(key(c));
    unique.set(key(c), seen ? { ...seen, byCode: seen.byCode || c.byCode, colour: seen.colour ?? c.colour } : c);
  }
  const all = [...unique.values()];
  // A model word most candidates share ("jersey", "bravia") tells them apart no better than none.
  const common = new Set(words.filter(word => all.filter(c => squash(c.title).includes(word)).length > all.length / 2));
  const sized = (c: Candidate) => source.category === "tv" ? inches(c.title) === source.screenInches
    : source.category === "phone" && memory(c.title).storageGb === source.storageGb;
  const points = (c: Candidate) => words.reduce((sum, word) => sum + (!common.has(word) && squash(c.title).includes(word) ? (/\d/.test(word) ? 3 : 2) : 0), 0)
    + (c.byCode ? 3 : 0) + (sized(c) ? 2 : 0) + (colours.some(w => (c.colour ?? c.title).toLowerCase().includes(w)) ? 1 : 0);
  const fused = new Map<string, number>();
  for (const list of kept) list.forEach((c, i) => fused.set(key(c), (fused.get(key(c)) ?? 0) + 1 / (5 + i)));
  return all.map(c => ({ c, points: points(c), fused: fused.get(key(c))! }))
    .sort((a, b) => b.points - a.points || b.fused - a.fused).map(x => x.c);
}

async function readPage(platform: "flipkart" | "myntra", id: string, signal: AbortSignal, cache: Cache): Promise<Listing | null> {
  const key = `page:v1:${platform}:${id}`;
  const cached = await cache.get<Listing>(key);
  if (cached) return cached;
  const url = listingUrl(platform, id);
  const page = platform === "flipkart" ? await hedge<Listing>([
    s => fetchHtml(url, within(s, 8000)).then(html => parseFlipkart(html, id.split(":")[0])),
    s => firecrawlHtml(url, within(s, 25_000), 600_000).then(html => html ? parseFlipkart(html, id.split(":")[0]) : null),
  ], signal, 6000) : await hedge<Listing>([
    s => fetchHtml(url, within(s, 8000)).then(parseMyntra),
    s => firecrawlHtml(url, within(s, 25_000), 600_000).then(html => html ? parseMyntra(html) : null),
  ], signal, 6000);
  if (page) await cache.put(key, page, TEN_MINUTES);
  return page;
}

// Croma blocks direct reads. TinyFish renders up to 10 pages in one call; Firecrawl's raw HTML covers what it misses.
async function readCroma(ids: string[], signal: AbortSignal, cache: Cache): Promise<(Listing | null)[]> {
  const pages = await Promise.all(ids.map(id => cache.get<Listing>("page:v1:croma:" + id)));
  const fresh = new Set<number>();
  const missing = ids.filter((_, i) => !pages[i]);
  const rendered = missing.length ? await tinyfishFetch(missing.map(id => listingUrl("croma", id)), within(signal, 20_000),
    { selectors: CROMA_SELECTORS, ttl: TEN_MINUTES, perUrlMs: 14_000 }).catch(() => []) : [];
  for (const listing of rendered.map(parseCromaMarkdown)) {
    const i = listing ? ids.indexOf(listing.id) : -1;
    if (i >= 0 && !pages[i]) { pages[i] = listing; fresh.add(i); }
  }
  await Promise.all(ids.map(async (id, i) => {
    if (pages[i]) return;
    const html = await firecrawlHtml(listingUrl("croma", id), within(signal, 15_000), 600_000).catch(() => null);
    pages[i] = html ? parseCromaHtml(html) : null;
    if (pages[i]) fresh.add(i);
  }));
  await Promise.all([...fresh].map(i => cache.put("page:v1:croma:" + ids[i], pages[i], TEN_MINUTES)));
  return pages;
}

const readListings = (platform: Platform, ids: string[], source: Identity, signal: AbortSignal, cache: Cache) => platform === "croma"
  ? readCroma(ids, signal, cache) : Promise.all(ids.map(id => readListing(platform, id, source, signal, cache)));

// Flipkart puts every colour and storage of a phone (or size of a TV) behind one listing; walk the variant chips
// to the source's variant, at most three hops.
async function readListing(platform: "flipkart" | "myntra", id: string, source: Identity, signal: AbortSignal, cache: Cache): Promise<Listing | null> {
  let page = await readPage(platform, id, signal, cache);
  const visited = new Set([page?.id]);
  for (let hop = 0; platform === "flipkart" && page && hop < 3; hop++) {
    const next = nextVariant(source, page as FlipkartPage);
    if (!next || visited.has(next)) break;
    visited.add(next);
    page = await readPage("flipkart", next, signal, cache) ?? page;
  }
  return page;
}

function nextVariant(source: Identity, page: FlipkartPage): string | null {
  const current = page.identity;
  const itm = page.id.split(":")[0];
  const asColour = (label: string) => ({ ...current, colour: label.split(" / ")[0], colourFamily: label.split(" / ")[1] ?? null });
  const fixes: ((label: string) => boolean)[] = [];
  if (source.colour && colourVerdict(source, current) !== "same") fixes.push(label => colourVerdict(source, asColour(label)) === "same");
  if (source.category === "phone" && source.storageGb && (current.storageGb !== source.storageGb || (source.ramGb && current.ramGb && current.ramGb !== source.ramGb))) {
    fixes.push(label => { const m = memory(label); return m.storageGb === source.storageGb && (!source.ramGb || !m.ramGb || m.ramGb === source.ramGb); });
  }
  if (source.category === "tv" && source.screenInches && current.screenInches !== source.screenInches) fixes.push(label => Number(label) === source.screenInches);
  for (const fix of fixes) {
    const variant = page.variants.find(v => !page.id.endsWith(":" + v.pid) && fix(v.label));
    if (variant) return itm + ":" + variant.pid;
  }
  return null;
}
