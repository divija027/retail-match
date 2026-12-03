export const PIN = "400001";
export const PIN_FORMAT = /^[1-9]\d{5}$/;
export const DEADLINE_MS = 20_000;
export const AMAZON_READ_MS = 24_000;
export const SEARCH_LIMIT = 5;
export const AMAZON_LINK_ERROR = "Paste exactly one Amazon India product link.";

export type Category = "tv" | "phone" | "sneakers" | "apparel" | "watch";
export type Status = "in_stock" | "out_of_stock" | "not_deliverable" | "unverified";

export type Identity = {
  name: string;
  category: Category | null;
  brand: string | null;
  model: string | null;
  modelName?: string;
  watchCode?: string;
  screen: number | null;
  ram: number | null;
  storage: number | null;
  colour: string | null;
  size: string | null;
  productCode?: string;
  variants?: Record<string, string>;
};

export type Offer = {
  price: number | null;
  pagePrice?: number;
  mrp?: number;
  fee: number | null;
  stock: "in_stock" | "out_of_stock" | "unknown";
  delivery: "deliverable" | "restricted" | "unknown";
  checkedSize: string | null;
  checkedAt: string;
};

export type Observation = { url: string; identity: Identity; offer: Offer };
export type Retailer = { host: string; name: string; discovered?: true };

export const FLIPKART = { host: "flipkart.com", name: "Flipkart" };
export const CROMA = { host: "croma.com", name: "Croma" };
export const MYNTRA = { host: "myntra.com", name: "Myntra" };
export const CASIO = { host: "casio.com", name: "Casio India" };
export const BOAT = { host: "boat-lifestyle.com", name: "boAt" };
export const TRUKE = { host: "truke.in", name: "Truke India" };
export const BOMBAY = { host: "bombayshavingcompany.com", name: "Bombay Shaving Company" };
export const HAVELLS = { host: "havells.com", name: "Havells" };
export const ZEPTO = { host: "zepto.com", name: "Zepto" };
export const BLINKIT = { host: "blinkit.com", name: "Blinkit" };
export const BIGBASKET = { host: "bigbasket.com", name: "BigBasket" };
const STORES: Retailer[] = [
  FLIPKART, CROMA, MYNTRA, CASIO,
  { host: "reliancedigital.in", name: "Reliance Digital" },
  { host: "vijaysales.com", name: "Vijay Sales" },
  { host: "jiomart.com", name: "JioMart" },
  { host: "samsung.com", name: "Samsung" },
  { host: "sathya.store", name: "Sathya" },
  BOAT, BOMBAY, TRUKE,
  HAVELLS, ZEPTO, BLINKIT,
  { host: "ajio.com", name: "AJIO" },
  { host: "nykaa.com", name: "Nykaa" },
  BIGBASKET,
  { host: "firstcry.com", name: "FirstCry" },
  { host: "bookswagon.com", name: "Bookswagon" },
];

export type Result = {
  retailer: Retailer;
  status: Status;
  observation: Observation;
  reason?: string;
};
export type CompareEvent =
  | { type: "source"; observation: Observation }
  | { type: "retailer"; position: number; result: Result }
  | { type: "similar"; results: Result[] }
  | { type: "error"; message: string }
  | { type: "done" };

export function matchesHost(url: URL, host: string) {
  return url.protocol === "https:" && !url.username && !url.password && !url.port
    && (url.hostname === host || url.hostname.endsWith("." + host));
}

function singleUrl(input: string) {
  const raw = input.trim();
  if (/[\s\p{Cc}<>"\\]/u.test(raw)) return null;
  const address = /^[a-z0-9][a-z0-9.-]+\//i.test(raw) ? "https://" + raw : raw;
  if (!/^https:\/\//i.test(address) || /https?:\/\//i.test(address.slice(8))) return null;
  const firstPath = address.indexOf("/", 8);
  if (firstPath >= 0 && /(?:amazon\.in|amzn\.(?:in|to))\//i.test(address.slice(firstPath + 1))) return null;
  return URL.parse(address);
}

export function amazonUrl(input: string): string | null {
  const url = singleUrl(input);
  if (!url || !matchesHost(url, "amazon.in")) return null;
  const asin = url.pathname.match(/\/(?:dp|gp\/(?:product|aw\/d)|exec\/obidos\/asin)\/([a-z0-9]{10})(?=\/|$)/i)?.[1];
  if (!asin) return null;
  const canonical = new URL("https://www.amazon.in/dp/" + asin.toUpperCase());
  for (const key of ["th", "psc"]) {
    const value = url.searchParams.get(key);
    if (value && /^[a-z0-9]{1,25}$/i.test(value)) canonical.searchParams.set(key, value);
  }
  return canonical.toString();
}

export function amazonShortUrl(input: string): string | null {
  const url = singleUrl(input);
  const host = url?.hostname;
  if (!url || !host || !["amzn.in", "amzn.to"].includes(host) || !matchesHost(url, host)) return null;
  if (!/^\/(?:d\/)?[a-z0-9]{4,20}\/?$/i.test(url.pathname)) return null;
  return url.origin + url.pathname;
}

export function retailerFromSearch(input: string): Retailer | null {
  const url = URL.parse(input);
  if (!url) return null;
  if (!matchesHost(url, url.hostname)) return null;
  const known = STORES.find(store => matchesHost(url, store.host));
  if (known) return known;
  const host = url.hostname.replace(/^www\./, "");
  const publicHost = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}$/.test(host);
  if (!publicHost || /\.(?:local|localhost|internal|test|invalid|example|onion|arpa)$/.test(host)
    || /(?:^|\.)(?:amazon|amzn|google|youtube|facebook|instagram|reddit)\./.test(host)) return null;
  return { host, name: host, discovered: true };
}

export function productUrl(input: string, retailer: Retailer): string | null {
  const url = URL.parse(input);
  if (!url || !matchesHost(url, retailer.host)) return null;
  const path = url.pathname;
  const pid = url.searchParams.get("pid");
  if (retailer.host === FLIPKART.host && (!/\/p\/itm[a-z0-9]+\/?$/i.test(path) || (/\/p\/itme\/?$/i.test(path) && !pid))) return null;
  if (retailer.host === CROMA.host && !/\/p\/\d+\/?$/i.test(path)) return null;
  if (retailer.host === MYNTRA.host && !/\/\d+\/buy\/?$/i.test(path)) return null;
  if (retailer === CASIO && (!["casio.com", "www.casio.com"].includes(url.hostname)
    || !/^\/in\/watches\/[a-z0-9-]+\/product\.[a-z0-9-]+\/?$/i.test(path))) return null;
  if (retailer.host === "samsung.com" && !path.startsWith("/in/")) return null;
  if (retailer.host === "boat-lifestyle.com" && !/^\/products\/[a-z0-9-]+\/?$/i.test(path)) return null;
  if (retailer === TRUKE && (!["truke.in", "www.truke.in"].includes(url.hostname)
    || !/^\/product\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/i.test(path))) return null;
  if (retailer === BOMBAY && (!["bombayshavingcompany.com", "www.bombayshavingcompany.com"].includes(url.hostname)
    || !/^\/products\/[a-z0-9-]+\/?$/i.test(path))) return null;
  if (retailer.host === "ajio.com" && !/\/p\/\d[\w-]*\/?$/i.test(path)) return null;
  if (retailer.host === "nykaa.com" && !/\/p\/\d+\/?$/i.test(path)) return null;
  if (retailer.host === "bigbasket.com" && !/^\/pd\/\d+\/[a-z0-9-]+\/?$/i.test(path)) return null;
  if (retailer.host === "firstcry.com" && !/\/\d+\/product-detail\/?$/i.test(path)) return null;
  if (retailer.host === "bookswagon.com" && !/^\/book\/[a-z0-9-]+\/\d{13}\/?$/i.test(path)) return null;
  if (retailer === HAVELLS && (!["havells.com", "www.havells.com", "shop.havells.com"].includes(url.hostname)
    || !/\/[a-z0-9-]+-[a-z]{2,}[a-z0-9]*\d{2}\.html$/i.test(path))) return null;
  if (retailer === ZEPTO && !/^\/pn\/[^/]+\/pvid\/[0-9a-f-]{36}\/?$/i.test(path)) return null;
  if (retailer === BLINKIT && !/^\/prn\/[^/]+\/prid\/\d+\/?$/i.test(path)) return null;
  if (path === "/" || /\/(?:search|reviews|editorial|blog)\b/i.test(path)) return null;
  if (retailer === FLIPKART) {
    url.hostname = "www.flipkart.com";
    url.pathname = path.replace(/^\/[a-z]{2}\/(?=[^/]+\/p\/)/i, "/");
  }
  if (retailer === MYNTRA && url.hostname === retailer.host) url.hostname = "www." + retailer.host;
  url.hash = "";
  for (const key of Array.from(url.searchParams.keys())) {
    if (/^(?:utm_.+|gclid|fbclid|srsltid|otracker1?|srno|iid|lid|marketplace|qH|fm|entryMethod|tgi)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.toString();
}

export function listingKey(input: string) {
  const url = new URL(input);
  const host = url.hostname.replace(/^(?:\d+\.)?www\./, "");
  if (host === "flipkart.com") return host + ":" + (url.searchParams.get("pid") ?? url.pathname.match(/\/p\/(itm[a-z0-9]+)/i)?.[1]);
  if (host === BOAT.host || host === BOMBAY.host) return host + url.pathname.replace(/\/$/, "");
  if (host === MYNTRA.host) return host + ":" + url.pathname.match(/\/(\d+)\/buy\/?$/i)?.[1];
  if (host === CASIO.host) return host + url.pathname.toLowerCase().replace(/\/$/, "");
  if (host === "bigbasket.com" || host === "bbnow.bigbasket.com") return "bigbasket.com:" + url.pathname.split("/")[2];
  if ([HAVELLS.host, ZEPTO.host, BLINKIT.host].includes(host)) return host + ":" + url.pathname.split("/").filter(Boolean).at(-1);
  return host + url.pathname + url.search;
}

export function normalized(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function colourName(value: string) {
  return normalized(value).replace(/\bgrey\b/g, "gray");
}

function compareGeneral(source: Identity, target: Identity) {
  if (source.brand && target.brand && normalized(source.brand) !== normalized(target.brand)) return "mismatch";
  const sameCode = !!source.productCode && source.productCode === target.productCode;
  if (source.productCode && target.productCode && !sameCode) return "mismatch";
  const sharedName = source.modelName && target.modelName && normalized(source.modelName) === normalized(target.modelName);
  const sourceNamed = source.model && source.modelName && normalized(source.model) === normalized(source.modelName);
  const targetNamed = target.model && target.modelName && normalized(target.model) === normalized(target.modelName);
  if (source.model && target.model && normalized(source.model) !== normalized(target.model)
    && !(sharedName && (sourceNamed || targetNamed))) return "mismatch";
  if (source.modelName && target.modelName && !sharedName) return "mismatch";
  if (source.colour && target.colour && colourName(source.colour) !== colourName(target.colour)) return "mismatch";
  let missingVariant = !!source.colour !== !!target.colour;
  const left = source.variants ?? {};
  const right = target.variants ?? {};
  for (const key of Object.keys({ ...left, ...right })) {
    const a = left[key] ?? (key === "pack" ? "1" : undefined);
    const b = right[key] ?? (key === "pack" ? "1" : undefined);
    if (a === b) continue;
    if (left[key] && right[key]) return "mismatch";
    missingVariant = true;
  }
  if (sameCode) return "match";
  if (missingVariant || target.category || (sharedName && (sourceNamed || targetNamed) && !(source.colour && target.colour))) return "unknown";
  return source.brand && source.model && target.brand && target.model ? "match" : "unknown";
}

export function compareIdentity(source: Identity, target: Identity): "match" | "mismatch" | "unknown" {
  if (!source.category) return compareGeneral(source, target);
  if (source.category === "watch") {
    if (target.category !== "watch") return target.category ? "mismatch" : "unknown";
    if (!source.brand || !target.brand) return "unknown";
    if (normalized(source.brand) !== normalized(target.brand)) return "mismatch";
    if (source.watchCode && target.watchCode) return source.watchCode === target.watchCode ? "match" : "mismatch";
    const left = source.model && watchModelKey(source.model);
    const right = target.model && watchModelKey(target.model);
    if (!left || !right) return "unknown";
    if (left === right) return "match";
    if (normalized(source.brand) === "casio" && left.replace(/1(?:Q|DF)$/, "1") === right.replace(/1(?:Q|DF)$/, "1")) return "unknown";
    return "mismatch";
  }
  const keys: (keyof Identity)[] = ["brand", "model", "category"];
  if (source.category === "tv") keys.push("screen");
  if (source.category === "phone") keys.push("ram", "storage");
  if (source.category === "sneakers" || source.category === "apparel") keys.push("colour");
  let missing = false;
  for (const key of keys) {
    const left = source[key];
    const right = target[key];
    if (left === null || right === null) {
      missing = true;
    } else if (typeof left === "string" && typeof right === "string") {
      const canonical = key === "colour" ? colourName : normalized;
      if (canonical(left) !== canonical(right)) return "mismatch";
    } else if (left !== right) {
      return "mismatch";
    }
  }
  return missing ? "unknown" : "match";
}

export const watchModelKey = (model: string) => model.toUpperCase().replace(/[ -]/g, "");

const relatedProductTypes = [/\b(?:earbuds?|tws|airdopes)\b/i, /\btrimmers?\b/i];
const productTitleEnd = /\b(?:for|compatible with|designed for|with|includes?)\b/i;
const accessoryTitle = /\b(?:case|cover|charger|adapter|replacement blade)\b/i;

export function similarReason(source: Identity, target: Identity): string | undefined {
  if (!source.brand || !target.brand || normalized(source.brand) !== normalized(target.brand)) return;
  if (source.category && target.category && source.category !== target.category) return;
  const targetTitle = target.name.split(productTitleEnd, 1)[0];
  if (!target.category && accessoryTitle.test(targetTitle)) return;

  const model = source.modelName ?? source.model ?? source.watchCode;
  const alternativeModel = target.modelName ?? target.model ?? target.watchCode;
  const sameModel = model && alternativeModel && normalized(model) === normalized(alternativeModel);
  const sameCode = source.productCode && source.productCode === target.productCode;
  const sourceTitle = source.name.split(productTitleEnd, 1)[0];
  const sameType = (source.category && source.category === target.category)
    || relatedProductTypes.some(type => type.test(sourceTitle) && type.test(targetTitle));
  if (!sameModel && !sameCode && !(sameType && alternativeModel)) return;

  if (model && alternativeModel && !sameModel && !sameCode) return "Different model · " + alternativeModel;
  if (source.colour && target.colour && colourName(source.colour) !== colourName(target.colour)) return "Different colour · " + target.colour;
  if (source.storage && target.storage && source.storage !== target.storage) return "Different storage · " + target.storage + " GB";
  if (source.ram && target.ram && source.ram !== target.ram) return "Different memory · " + target.ram + " GB RAM";
  if (source.screen && target.screen && source.screen !== target.screen) return "Different screen size · " + target.screen + " inch";
  return sameModel || sameCode ? "Exact variant unverified" : "Related model · " + alternativeModel;
}

export function resultFor(retailer: Retailer, observation: Observation, source: Identity): Result {
  const { offer } = observation;
  const sizeKnown = !source.size || (offer.checkedSize && normalized(offer.checkedSize) === normalized(source.size));
  if (sizeKnown && offer.stock === "out_of_stock") return { retailer, observation, status: "out_of_stock" };
  if (sizeKnown && offer.delivery === "restricted") return { retailer, observation, status: "not_deliverable" };
  if (sizeKnown && offer.stock === "in_stock" && offer.delivery === "deliverable") {
    return { retailer, observation, status: "in_stock" };
  }
  return {
    retailer, observation, status: "unverified",
    reason: sizeKnown ? "Exact match found. Purchase availability for this PIN is unverified."
      : "Exact match found. Availability for the Amazon-selected size is unverified.",
  };
}
