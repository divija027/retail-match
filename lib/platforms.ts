import { listingUrl, productId, type Category, type Gender, type Identity, type Listing, type Platform } from "./domain.ts";
import { codeKey, gb, inches } from "./match.ts";
import type { SearchHit, TinyPage } from "./providers.ts";

// colour and gender come from a store's own search data when it gives them; byCode marks a hit from a model-code search.
export type Candidate = { platform: Platform; id: string; url: string; title: string; colour?: string | null; gender?: Gender | null; byCode?: boolean };
export type Variant = { pid: string; label: string; inStock: boolean };
export type FlipkartPage = Listing & { variants: Variant[] };
type Node = Record<string, unknown>;

const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
const at = (node: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((value, key) => value && typeof value === "object" ? (value as Node)[key] : undefined, node);
export const stripTags = (html: unknown) => typeof html === "string"
  ? html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim() : "";

function walk(node: unknown, visit: (node: Node) => void) {
  if (Array.isArray(node)) for (const item of node) walk(item, visit);
  else if (node && typeof node === "object") {
    visit(node as Node);
    for (const value of Object.values(node)) walk(value, visit);
  }
}

// Stores embed their page data as `window.__NAME__ = {...}` in a script tag. Croma's is JavaScript, not JSON.
export function scriptJson(html: string, name: string): unknown {
  const start = html.indexOf(name);
  if (start < 0) return null;
  const open = html.indexOf("{", start);
  const end = html.indexOf("</script>", open);
  if (open < 0 || end < 0) return null;
  const body = html.slice(open, end).trim().replace(/;$/, "");
  try {
    return JSON.parse(body);
  } catch {
    try { return JSON.parse(body.replace(/:\s*undefined\b/g, ":null")); } catch { return null; }
  }
}

export function genderOf(value: string | null | undefined): Gender | null {
  if (!value) return null;
  if (/\bunisex\b/i.test(value)) return "unisex";
  if (/\b(?:women|womens|women's|ladies|girls?)\b/i.test(value)) return "women";
  if (/\b(?:men|mens|men's|boys?)\b/i.test(value)) return "men";
  return /\bkids?\b/i.test(value) ? "kids" : null;
}

export const networkOf = (value: string | null | undefined) => /\b5G\b/i.test(value ?? "") ? "5G" as const
  : /\b(?:4G|LTE)\b/i.test(value ?? "") ? "4G" as const : null;

// A spec value is a model code when it carries digits and no spaces (K-55S25EM2), not a name (Court Vision Alta).
const codeLike = (value: string | null) => !!value && /\d/.test(value) && !/\s/.test(value) && value.length >= 4;

const blank = (title: string): Identity => ({
  title, category: null, brand: null, model: null, codes: [], colour: null, colourFamily: null, gender: null,
  ramGb: null, storageGb: null, screenInches: null, network: null,
});

// ---------- Flipkart

const FLIPKART_CATEGORY: Record<string, Category> = { MOB: "phone", TVS: "tv", SHO: "sneakers", TSH: "apparel" };

export function storageRam(label: string): { storageGb: number | null; ramGb: number | null } {
  const [storage, ram] = label.split("+");
  return { storageGb: gb(storage), ramGb: gb(ram) };
}

export function parseFlipkart(html: string, itm: string): FlipkartPage | null {
  const state = scriptJson(html, "window.__INITIAL_STATE__");
  const psi = at(state, "multiWidgetState", "pageDataResponse", "pageContext", "fdpEventTracking", "events", "psi");
  const pid = text(at(psi, "fsn"));
  if (!pid) return null;
  const specs: Record<string, string> = {};
  const variants: Variant[] = [];
  let title: string | null = null;
  walk(state, node => {
    const name = at(node, "label_0", "value", "text"), values = at(node, "label_1", "value", "text");
    if (typeof name === "string" && Array.isArray(values) && values.length && values.every(v => typeof v === "string")) {
      specs[name.toLowerCase()] ??= values.join(", ");
    }
    title ??= text(at(node, "customEllipsisData_0", "value", "prependingText"));
    const kind = text(node.contentType), variant = text(node.productId), label = text(node.contentTitle);
    if (kind?.endsWith(":Variant") && variant && label && !variants.some(v => v.pid === variant && v.label === label)) {
      variants.push({ pid: variant, label, inStock: !kind.startsWith("OutOfStock") });
    }
  });
  const selected = Object.fromEntries((Array.isArray(at(psi, "swa")) ? at(psi, "swa") as Node[] : [])
    .map(attribute => [String(attribute.attributeName), String(attribute.attributeValue)]));
  const name = title ?? "";
  const [colour, family] = (selected.color ?? specs["brand color"] ?? specs.color ?? "").split(" / ").map(part => part.trim() || null);
  const memory = storageRam(selected["storage+ram"] ?? "");
  const modelName = text(specs["model name"]);
  const status = text(at(psi, "pls", "availabilityStatus")) ?? "";
  const identity: Identity = {
    ...blank(name),
    category: FLIPKART_CATEGORY[pid.slice(0, 3)] ?? null,
    brand: text(at(psi, "bd")),
    model: modelName && !codeLike(modelName) ? modelName : null,
    codes: [...new Set([modelName, specs["model number"], specs["model id"], specs["style code"], specs["article number"], name.match(/\(([A-Z0-9][A-Z0-9-]{4,})\)\s*$/)?.[1]]
      .filter((code): code is string => codeLike(code ?? null) || !!code?.startsWith("#")))],
    colour,
    colourFamily: family ?? text(specs.color),
    gender: genderOf(specs["ideal for"] ?? name.match(/\bfor (men|women|unisex|boys|girls)\b/i)?.[0]),
    ramGb: memory.ramGb ?? gb(specs.ram),
    storageGb: memory.storageGb ?? gb(specs["internal storage"]),
    screenInches: Number(selected.display_size) || inches(specs["display size"]),
    network: pid.startsWith("MOB") ? networkOf(name) : null,
  };
  const price = Number(at(psi, "ppd", "finalPrice"));
  return {
    platform: "flipkart", id: itm + ":" + pid, url: listingUrl("flipkart", itm + ":" + pid), identity, variants,
    state: /DISCONTINUED/.test(status) ? "discontinued" : status === "IN_STOCK" ? "in_stock" : "out_of_stock",
    ...(price > 0 ? { price } : {}),
  };
}

export function parseFlipkartSearch(html: string): Candidate[] {
  const itmOf = new Map<string, string>();
  for (const [, itm, pid] of html.matchAll(/href="\/[^"]*?\/p\/(itm[a-z0-9]+)\?pid=([A-Z0-9]{16})/g)) if (!itmOf.has(pid)) itmOf.set(pid, itm);
  const found: Candidate[] = [];
  walk(scriptJson(html, "window.__INITIAL_STATE__"), node => {
    const pid = text(node.id), title = text(at(node, "titles", "title"));
    const itm = pid && itmOf.get(pid);
    if (itm && title && !found.some(c => c.id.endsWith(":" + pid))) {
      found.push({ platform: "flipkart", id: itm + ":" + pid, url: listingUrl("flipkart", itm + ":" + pid), title });
    }
  });
  return found;
}

// ---------- Myntra

export function parseMyntra(html: string): Listing | null {
  const pdp = at(scriptJson(html, "window.__myx"), "pdpData") as Node | undefined;
  const id = pdp && (typeof pdp.id === "number" || typeof pdp.id === "string") ? String(pdp.id) : null;
  const name = text(pdp?.name);
  if (!pdp || !id || !name) return null;
  const sizes = Array.isArray(pdp.sizes) ? pdp.sizes as Node[] : [];
  const type = text(at(pdp, "analytics", "articleType")) ?? "";
  const description = (Array.isArray(pdp.productDetails) ? pdp.productDetails as Node[] : []).map(d => stripTags(d.description)).join(" ");
  const ankle = text(at(pdp, "articleAttributes", "Ankle Height")); // "High-Top" vs "Regular" tells a Chuck Taylor Hi from an Ox
  const colour = text(pdp.baseColour);
  const price = Number(at(pdp, "price", "discounted"));
  return {
    platform: "myntra", id, url: listingUrl("myntra", id),
    identity: {
      ...blank(name),
      category: /shoe|sneaker|footwear/i.test(type) ? "sneakers" : /shirt|polo|jersey|tee/i.test(type) ? "apparel" : null,
      brand: text(at(pdp, "brand", "name")),
      model: stripTags(at(pdp, "articleAttributes", "Collection Name")) || null,
      colour, colourFamily: colour,
      gender: genderOf(text(at(pdp, "analytics", "gender"))),
      details: [type, ankle && "Ankle height: " + ankle, description].filter(Boolean).join(". ").slice(0, 500),
    },
    state: at(pdp, "flags", "outOfStock") !== true && sizes.some(size => size.available === true) ? "in_stock" : "out_of_stock",
    ...(price > 0 ? { price } : {}),
  };
}

export function parseMyntraSearch(html: string): Candidate[] {
  const products = at(scriptJson(html, "window.__myx"), "searchData", "results", "products");
  return (Array.isArray(products) ? products as Node[] : []).flatMap(product => {
    const id = product.productId === undefined ? null : String(product.productId);
    const title = [text(product.brand), text(product.productName)].filter(Boolean).join(" ");
    return id && /^\d{6,10}$/.test(id) && title
      ? [{ platform: "myntra" as const, id, url: listingUrl("myntra", id), title, colour: text(product.primaryColour), gender: genderOf(text(product.gender)) }] : [];
  });
}

export const myntraSearchUrl = (query: string) =>
  "https://www.myntra.com/" + query.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "?rawQuery=" + encodeURIComponent(query);

// ---------- Croma

export const CROMA_SELECTORS = ["#pdpdatael", "#specification_container", ".approvalStatus-span-message"];

function cromaIdentity(title: string, specs: Record<string, string>): Identity {
  const kind = [specs["mobile type"], specs["television type"], specs["generic name"]].join(" ");
  const category: Category | null = /mobile|smartphone/i.test(kind) ? "phone" : /television|tv/i.test(kind) ? "tv" : null;
  return {
    ...blank(title),
    category,
    brand: text(specs.brand?.split("|")[0]),
    model: text(specs["model series"]),
    codes: [specs["model number"]].filter((code): code is string => codeLike(code ?? null)),
    colour: text(specs["brand color"]),
    colourFamily: text(specs.color),
    ramGb: gb(specs.ram),
    storageGb: gb(specs["internal storage"]),
    screenInches: category === "tv" ? inches(specs["screen size in inches"]) ?? inches(title) : null,
    network: category === "phone" ? networkOf(specs["cellular technology"]) : null,
    details: [title, specs["model year"] && "Model year " + specs["model year"]].filter(Boolean).join(". "),
  };
}

// TinyFish markdown of Croma's buy box + spec table. The discontinued marker only renders on discontinued pages.
export function parseCromaMarkdown(page: TinyPage): Listing | null {
  const id = productId("croma", page.final_url ?? page.url);
  const specs: Record<string, string> = {};
  const lines = page.text.split("\n").map(line => line.trim()).filter(Boolean);
  lines.forEach((line, index) => {
    const label = line.match(/^(?:[*+]\s*)*####\s+(.+)$/)?.[1];
    const value = lines[index + 1]?.replace(/^[*+]\s*/, "");
    if (label && value && !value.startsWith("#")) specs[label.toLowerCase()] ??= value;
  });
  if (!id || !specs.brand) return null;
  const title = (page.title ?? "").replace(/^Buy\s+/i, "").replace(/\s+Online\s*[-–]\s*Croma\s*$/i, "").trim();
  const discontinued = !(page.unmatched_selectors ?? []).includes(".approvalStatus-span-message");
  return {
    platform: "croma", id, url: listingUrl("croma", id), identity: cromaIdentity(title, specs),
    state: discontinued ? "discontinued" : /\b(?:out of stock|notify me|sold out|currently unavailable)\b/i.test(page.text) ? "out_of_stock" : "in_stock",
  };
}

// Fallback read: Croma's server-rendered page data via a raw HTML scrape.
export function parseCromaHtml(html: string): Listing | null {
  const pdp = at(scriptJson(html, "window.__INITIAL_DATA__"), "pdpReducer", "pdpData") as Node | undefined;
  const id = text(pdp?.code), name = text(pdp?.name);
  if (!pdp || !id || !name) return null;
  const specs: Record<string, string> = {};
  for (const group of Array.isArray(pdp.classifications) ? pdp.classifications as Node[] : []) {
    for (const feature of Array.isArray(group.features) ? group.features as Node[] : []) {
      const values = (Array.isArray(feature.featureValues) ? feature.featureValues as Node[] : []).map(v => text(v.value)).filter(Boolean);
      if (typeof feature.name === "string" && values.length) specs[feature.name.toLowerCase()] ??= values.join(", ");
    }
  }
  return {
    platform: "croma", id, url: listingUrl("croma", id), identity: cromaIdentity(name, specs),
    state: pdp.approvalStatus === "discontinued" ? "discontinued" : "in_stock",
  };
}

// ---------- web search results

// A hit is a code hit when it came from a code search or its snippet shows one of the source's model codes.
export function candidatesFromHits(platform: Platform, hits: SearchHit[], codes: string[] = [], byCode = false): Candidate[] {
  const found: Candidate[] = [];
  for (const hit of hits) {
    const id = productId(platform, hit.url);
    const shown = codeKey(hit.title + " " + hit.text);
    const coded = byCode || codes.some(code => codeKey(code).length >= 5 && shown.includes(codeKey(code)));
    if (id && !found.some(c => c.id === id)) found.push({ platform, id, url: listingUrl(platform, id), title: hit.title, ...(coded ? { byCode: true } : {}) });
  }
  return found;
}
