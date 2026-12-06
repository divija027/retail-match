import { z } from "zod";
import type { Category, Identity, Source } from "./domain.ts";
import { extractIdentity } from "./llm.ts";
import { gb, inches, squash } from "./match.ts";
import { genderOf, networkOf, stripTags } from "./platforms.ts";
import { firecrawlHtml, hedge, spidraAmazon, tavilySearch, within } from "./providers.ts";
import type { Trace } from "./telemetry.ts";

export type AmazonPage = {
  title: string;
  docTitle: string;
  byline: string | null;
  facts: Record<string, string>;
  crumbs: string;
  bullets: string[];
  landingAsin: string | null;
  currentAsin: string | null;  // the child Amazon actually rendered; null when unknown
  variants: Record<string, Record<string, string>>; // asin → dimension → value
};

const clean = (html: string) => stripTags(html.replace(/&#39;/g, "'").replace(/&quot;/g, '"')).replace(/[‎‏]/g, "").trim();

export function parseAmazonHtml(html: string): AmazonPage | null {
  const title = clean(html.match(/<span[^>]*id="productTitle"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? "");
  if (!title) return null;
  const facts: Record<string, string> = {};
  for (const [, row] of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(cell => clean(cell[1]));
    if (cells.length === 2 && cells[0].length < 60 && cells[1] && cells[1].length < 200) facts[cells[0]] ??= cells[1];
  }
  for (const [, key, value] of html.matchAll(/<span class="a-text-bold">([\s\S]*?)<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/g)) {
    const name = clean(key).replace(/\s*:$/, "");
    if (name && name.length < 60 && clean(value).length < 200) facts[name] ??= clean(value);
  }
  const asin = (name: string) => html.match(new RegExp(`"${name}"\\s*:\\s*"([A-Z0-9]{10})"`))?.[1] ?? null;
  const dims: string[] = JSON.parse(html.match(/"dimensions"\s*:\s*(\[[^\]]*\])/)?.[1] ?? "[]");
  const values: Record<string, string[]> = JSON.parse(html.match(/"dimensionValuesDisplayData"\s*:\s*(\{[^}]*\})/)?.[1] ?? "{}");
  const crumbs = html.match(/id="wayfinding-breadcrumbs_feature_div"([\s\S]*?)<\/ul>/)?.[1] ?? "";
  const bullets = html.match(/id="feature-bullets"([\s\S]*?)<\/ul>/)?.[1] ?? "";
  return {
    title,
    docTitle: clean(html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? ""),
    byline: clean(html.match(/id="bylineInfo"[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? "") || null,
    facts,
    crumbs: [...crumbs.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)].map(link => clean(link[1])).filter(Boolean).join(" > "),
    bullets: [...bullets.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map(item => clean(item[1])).filter(Boolean).slice(0, 6),
    landingAsin: asin("landingAsin"),
    currentAsin: asin("currentAsin"),
    variants: Object.fromEntries(Object.entries(values).filter(([, v]) => v.length === dims.length)
      .map(([child, v]) => [child, Object.fromEntries(dims.map((dim, i) => [dim, v[i]]))])),
  };
}

const spidraProduct = z.object({
  title: z.string(), brand: z.string().nullish(), byline: z.string().nullish(), modelNumber: z.string().nullish(),
  partNumber: z.string().nullish(), categories: z.array(z.unknown()).nullish(), bullets: z.array(z.unknown()).nullish(),
  specifications: z.record(z.string(), z.unknown()).nullish(),
  variations: z.object({ dimensions: z.array(z.string()), options: z.array(z.object({ asin: z.string(), values: z.array(z.string()) })) }).nullish().catch(null),
});

// Spidra labels a substituted page with the requested ASIN, so substitution is inferred from its own variation list.
export function parseSpidraAmazon(raw: unknown, asin: string): AmazonPage | null {
  const parsed = spidraProduct.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data;
  const facts: Record<string, string> = {};
  for (const [name, value] of Object.entries(item.specifications ?? {})) if (typeof value === "string" || typeof value === "number") facts[name] = String(value);
  if (item.brand) facts.Brand ??= item.brand;
  if (item.modelNumber) facts["Item model number"] ??= item.modelNumber;
  if (item.partNumber) facts["Manufacturer Part Number"] ??= item.partNumber;
  const dims = item.variations?.dimensions ?? [];
  const variants = Object.fromEntries((item.variations?.options ?? []).filter(o => o.values.length === dims.length)
    .map(o => [o.asin, Object.fromEntries(dims.map((dim, i) => [dim, o.values[i]]))]));
  const shown = Object.keys(variants).length && !variants[asin] ? null : asin;
  return {
    title: item.title, docTitle: item.title, byline: item.byline ?? null, facts,
    crumbs: (item.categories ?? []).map(c => typeof c === "string" ? c : (c as { name?: string })?.name ?? "").filter(Boolean).join(" > "),
    bullets: (item.bullets ?? []).filter((b): b is string => typeof b === "string").slice(0, 6),
    landingAsin: asin, currentAsin: shown, variants,
  };
}

// Firecrawl's raw HTML shows which child Amazon rendered; Spidra is the hedge if Firecrawl is slow or failing.
export function readAmazon(asin: string, signal: AbortSignal): Promise<AmazonPage | null> {
  const url = "https://www.amazon.in/dp/" + asin;
  return hedge<AmazonPage>([
    async s => { const html = await firecrawlHtml(url, within(s, 30_000), 86_400_000); return html ? parseAmazonHtml(html) : null; },
    async s => parseSpidraAmazon(await spidraAmazon(url, within(s, 45_000)), asin),
  ], signal, 12_000);
}

const KINDS: [RegExp, Category][] = [
  [/smart ?phones?|mobile phones?|\bmobiles?\b|iphone/i, "phone"],
  [/televisions?|\btv\b/i, "tv"],
  [/sneakers?|shoes?|footwear/i, "sneakers"],
  [/t-?shirts?|\btees?\b|polos?|jerseys?/i, "apparel"],
];
const ACCESSORY = /\b(?:cases?|covers?|protectors?|tempered|chargers?|cables?|adapters?|stands?|mounts?|remotes?|skins?|straps?|accessor(?:y|ies))\b/i;

export function categoryOf(page: AmazonPage): Category | null {
  for (const text of [page.crumbs.split(" > ").at(-1), page.facts["Item Type Name"], page.facts["Generic Name"], page.title]) {
    if (!text) continue;
    if (ACCESSORY.test(text)) return null;
    const kind = KINDS.find(([pattern]) => pattern.test(text));
    if (kind) return kind[1];
  }
  return null;
}

// "8GB + 128GB", "128 GB + 8 GB", "4GB+64GB", "1 TB": the smaller amount is RAM.
export function memory(value: string | null | undefined): { ramGb: number | null; storageGb: number | null } {
  const sizes = [...(value ?? "").matchAll(/\d+(?:\.\d+)?\s*(?:GB|TB)\b/gi)].map(m => gb(m[0])).filter((n): n is number => n !== null);
  if (sizes.length >= 2) return { ramGb: Math.min(...sizes), storageGb: Math.max(...sizes) };
  return { ramGb: null, storageGb: sizes[0] ?? null };
}

const dimension = (variant: Record<string, string> | null, pattern: RegExp) =>
  variant ? Object.entries(variant).find(([name]) => pattern.test(name))?.[1] ?? null : null;
const CODE_FACTS = ["Item model number", "Model Number", "Style Number", "Manufacturer Part Number", "Model Name", "Model name"];
const GENERIC_COLOUR = /^(?:black|white|grey|gray|silver|gold|blue|navy|red|maroon|green|yellow|orange|pink|purple|brown|beige|off white)$/i;

// The linked child's own title, from sites that track amazon.in by ASIN, when Amazon's page no longer lists it.
async function linkedTitleFromWeb(asin: string, page: AmazonPage, signal: AbortSignal): Promise<string | null> {
  const hits = await tavilySearch(asin, within(signal, 9000)).catch(() => []);
  const brandWord = squash((page.facts.Brand ?? page.title).split(" ")[0]);
  for (const hit of hits) {
    const host = URL.parse(hit.url)?.hostname ?? "";
    if (!hit.url.toUpperCase().includes(asin) || (/(?:^|\.)amazon\./.test(host) && !host.endsWith("amazon.in"))) continue;
    const title = hit.title.replace(/^(?:price history\s*-\s*)/i, "").replace(/\s*(?:\||-)\s*(?:pricediff|flipshope|amazon\.in).*$/i, "").trim();
    const namesVariant = /\d\s*(?:GB|TB)\b|\([^)]+\)/i.test(title); // "(512 GB) - Silver", not a bare name or "- ₹4295 at amazon"
    const sameProduct = squash(title).includes(brandWord) || squash(title).includes(squash(page.title.split(/[|(,]/)[0]).slice(0, 12));
    if (namesVariant && sameProduct) return title;
  }
  return null;
}

export async function buildSource(asin: string, url: string, page: AmazonPage, signal: AbortSignal, trace: Trace): Promise<Source> {
  const linked = page.variants[asin] ?? null;
  const substituted = page.currentAsin ? page.currentAsin !== asin : !linked && Object.keys(page.variants).length > 0;
  // When the rendered child is unknown (Spidra), a value every child shares (one colour in several sizes) is still known.
  const children = Object.values(page.variants);
  const shared = children.length ? Object.fromEntries(Object.entries(children[0]).filter(([dim, value]) => children.every(v => v[dim] === value))) : {};
  const shown = page.currentAsin ? page.variants[page.currentAsin] ?? null : Object.keys(shared).length ? shared : null;
  const webTitle = substituted && !linked ? await linkedTitleFromWeb(asin, page, signal) : null;
  // Facts on a substituted page describe the sibling Amazon rendered; use them only when we fall back to that sibling.
  const ownFacts = !substituted || (!linked && !webTitle);
  const variant = linked ?? (ownFacts ? shown : null);
  const facts = ownFacts ? page.facts : Object.fromEntries(Object.entries(page.facts)
    .filter(([name]) => !/colou?r|storage|ram|memory|model|part number|style/i.test(name)));
  const evidence = [
    "Title: " + (webTitle ?? page.title),
    webTitle ? "" : "Page title: " + page.docTitle,
    page.byline ? "Byline: " + page.byline : "",
    variant ? "Selected variant: " + Object.values(variant).join(", ") : "",
    page.crumbs ? "Category: " + page.crumbs : "",
    ...Object.entries(facts).slice(0, 40).map(([name, value]) => name + ": " + value),
    ...page.bullets.map(bullet => "- " + bullet.slice(0, 200)),
  ].filter(Boolean).join("\n");
  const read = await extractIdentity(evidence, signal, trace);
  const category = categoryOf(page);
  const titled = webTitle ?? page.title;
  const fromVariant = memory(variant ? Object.values(variant).join(" ") : null);
  const fromTitle = memory(titled.match(/\d+\s*(?:GB|TB)(?:\s*RAM)?(?:\s*[,+]\s*\d+\s*(?:GB|TB))?(?:\s*Storage)?/i)?.[0]);
  const specColour = facts.Colour ?? facts.Color ?? null;
  const codes = ownFacts ? [...new Set([
    ...CODE_FACTS.map(name => facts[name]).filter((code): code is string => !!code && /\d/.test(code) && !/\s/.test(code.trim())),
    ...[page.docTitle.match(/\(([A-Z0-9][A-Z0-9-]{4,})\)/)?.[1]].filter((code): code is string => !!code),
  ])] : [];
  const identity: Identity = {
    title: titled,
    category,
    brand: facts.Brand ?? facts["Brand Name"] ?? page.byline?.match(/^(?:Visit the|Brand:)\s+(.+?)(?:\s+Store)?$/i)?.[1] ?? read?.brand ?? null,
    model: read?.model ?? null,
    codes,
    colour: dimension(variant, /colou?r/i) ?? read?.colour ?? specColour,
    colourFamily: ownFacts && specColour && GENERIC_COLOUR.test(specColour) ? specColour : null,
    gender: genderOf(facts.Department) ?? genderOf(titled) ?? read?.gender ?? null,
    ramGb: category === "phone" ? fromVariant.ramGb ?? gb(facts["RAM Memory Installed Size"] ?? facts.RAM) ?? fromTitle.ramGb : null,
    storageGb: category === "phone" ? fromVariant.storageGb ?? gb(facts["Memory Storage Capacity"]) ?? fromTitle.storageGb : null,
    screenInches: category === "tv" ? inches(dimension(variant, /size/i)) ?? inches(facts["Screen Size"]) ?? inches(titled) : null,
    network: category === "phone" ? networkOf(titled) ?? networkOf(read?.model) : null,
    details: read?.details,
  };
  const note = substituted && !linked && !webTitle
    ? "Amazon now shows " + (shown ? Object.values(shown).filter(v => !/care\b/i.test(v)).join(", ") : "another variant") + " for this link, so that is what we compared."
    : undefined;
  return { asin, url, identity, searchNames: read?.searchNames ?? [], ...(note ? { note } : {}) };
}
