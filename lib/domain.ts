export const PIN = "400001";
export const DEADLINE_MS = 12_000;
export const AMAZON_LINK_ERROR = "Paste exactly one full Amazon India product link.";

export type Category = "tv" | "phone" | "sneakers" | "apparel";
export type Status = "in_stock" | "out_of_stock" | "not_listed" | "not_deliverable" | "unverified";

export type Identity = {
  name: string;
  category: Category | null;
  brand: string | null;
  model: string | null;
  screen: number | null;
  ram: number | null;
  storage: number | null;
  colour: string | null;
  size: string | null;
};

export type Offer = {
  price: number | null;
  fee: number | null;
  stock: "in_stock" | "out_of_stock" | "unknown";
  delivery: "deliverable" | "restricted" | "unknown";
  checkedSize: string | null;
  checkedAt: string;
};

export type Observation = { url: string; identity: Identity; offer: Offer };
export type Retailer = { host: string; name: string };

export const FLIPKART = { host: "flipkart.com", name: "Flipkart" };
export const CROMA = { host: "croma.com", name: "Croma" };
export const MYNTRA = { host: "myntra.com", name: "Myntra" };
export const EXTRA_STORES: Retailer[] = [
  { host: "reliancedigital.in", name: "Reliance Digital" },
  { host: "vijaysales.com", name: "Vijay Sales" },
  { host: "jiomart.com", name: "JioMart" },
  { host: "samsung.com", name: "Samsung" },
  { host: "sathya.store", name: "Sathya" },
];

export type Result = {
  retailer: Retailer;
  status: Status;
  observation?: Observation;
  reason?: string;
  extra?: boolean;
};
export type CompareEvent =
  | { type: "source"; observation: Observation; retailers: Retailer[] }
  | { type: "retailer"; result: Result }
  | { type: "error"; message: string }
  | { type: "done" };

export function matchesHost(url: URL, host: string) {
  return url.protocol === "https:" && !url.username && !url.password && !url.port
    && (url.hostname === host || url.hostname.endsWith("." + host));
}

export function amazonUrl(input: string): string | null {
  const raw = input.trim();
  if (!/^https:\/\//i.test(raw) || /[\s\p{Cc}<>"\\]/u.test(raw) || /https?:\/\//i.test(raw.slice(8))) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!matchesHost(url, "amazon.in")) return null;
  const asin = url.pathname.match(/\/(?:dp|gp\/product)\/([a-z0-9]{10})(?=\/|$)/i)?.[1];
  if (!asin) return null;
  const canonical = new URL("https://www.amazon.in/dp/" + asin.toUpperCase());
  for (const key of ["th", "psc"]) {
    const value = url.searchParams.get(key);
    if (value && /^[a-z0-9]{1,25}$/i.test(value)) canonical.searchParams.set(key, value);
  }
  return canonical.toString();
}

export function productUrl(input: string, retailer: Retailer): string | null {
  const url = URL.parse(input);
  if (!url || !matchesHost(url, retailer.host)) return null;
  const path = url.pathname;
  const pid = url.searchParams.get("pid");
  if (retailer.host === FLIPKART.host && (!/\/p\/itm[a-z0-9]+\/?$/i.test(path) || (/\/p\/itme\/?$/i.test(path) && !pid))) return null;
  if (retailer.host === CROMA.host && !/\/p\/\d+\/?$/i.test(path)) return null;
  if (retailer.host === MYNTRA.host && !/\/\d+\/buy\/?$/i.test(path)) return null;
  if (retailer.host === "samsung.com" && !path.startsWith("/in/")) return null;
  if (path === "/" || /\/(?:search|reviews|editorial|blog)\b/i.test(path)) return null;
  url.hash = "";
  for (const key of Array.from(url.searchParams.keys())) {
    if (/^(?:utm_.+|gclid|fbclid|otracker1?|srno|iid|lid|marketplace|qH|fm|entryMethod|tgi)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.toString();
}

export function listingKey(input: string) {
  const url = new URL(input);
  const host = url.hostname.replace(/^(?:\d+\.)?www\./, "");
  if (host === "flipkart.com") return host + ":" + (url.searchParams.get("pid") ?? url.pathname.match(/\/p\/(itm[a-z0-9]+)/i)?.[1]);
  return host + url.pathname + url.search;
}

export function normalized(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function compareIdentity(source: Identity, target: Identity): "match" | "mismatch" | "unknown" {
  if (!source.category) return "unknown";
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
      const canonical = (value: string) => {
        const text = normalized(value);
        return key === "colour" ? text.replace(/\bgrey\b/g, "gray") : text;
      };
      if (canonical(left) !== canonical(right)) return "mismatch";
    } else if (left !== right) {
      return "mismatch";
    }
  }
  return missing ? "unknown" : "match";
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

export function retailersFor(category: Category | null) {
  return category === "phone" || category === "tv" ? [FLIPKART, CROMA] : [FLIPKART, MYNTRA];
}
