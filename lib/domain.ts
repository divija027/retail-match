export const AMAZON_LINK_ERROR = "Paste exactly one Amazon India product link.";
export const DEADLINE_MS = 45_000;

export type Category = "phone" | "tv" | "sneakers" | "apparel";
export type Platform = "flipkart" | "croma" | "myntra";
export type Gender = "men" | "women" | "unisex" | "kids";

// The assignment's routing table: which platforms each category is checked on.
export const PLATFORMS: Record<Category, Platform[]> = {
  phone: ["flipkart", "croma"],
  tv: ["flipkart", "croma"],
  sneakers: ["flipkart", "myntra"],
  apparel: ["flipkart", "myntra"],
};
export const PLATFORM_NAME: Record<Platform, string> = { flipkart: "Flipkart", croma: "Croma", myntra: "Myntra" };
export const CATEGORY_NAME: Record<Category, string> = {
  phone: "Smartphone", tv: "Television", sneakers: "Sneakers", apparel: "T-shirt, polo or jersey",
};

export type Identity = {
  title: string;
  category: Category | null;
  brand: string | null;
  model: string | null;       // marketed model name, e.g. "Galaxy M36 5G"
  codes: string[];            // manufacturer model, style or article codes
  colour: string | null;      // most specific colour name given
  colourFamily: string | null; // generic family when the store gives one (e.g. Flipkart "Color")
  gender: Gender | null;
  ramGb: number | null;
  storageGb: number | null;
  screenInches: number | null;
  network: "4G" | "5G" | null;
  details?: string;           // short extra evidence for the model judge
};

export type Source = { asin: string; url: string; identity: Identity; searchNames: string[]; note?: string };
export type Listing = {
  platform: Platform; id: string; url: string; identity: Identity;
  state: "in_stock" | "out_of_stock" | "discontinued"; price?: number;
};
export type PlatformResult =
  | { state: "in_stock" | "out_of_stock"; url: string; title: string; price?: number }
  | { state: "not_listed" }
  | { state: "couldnt_check"; reason: string };
export type CompareEvent =
  | { type: "source"; source: Source }
  | { type: "platform"; platform: Platform; result: PlatformResult }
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

export const asinOf = (canonicalAmazonUrl: string) => new URL(canonicalAmazonUrl).pathname.split("/").at(-1)!;

// Stable product id on each platform; Flipkart variants share an itm id and differ by pid.
export function productId(platform: Platform, input: string): string | null {
  const url = URL.parse(input);
  if (!url || !matchesHost(url, platform + ".com")) return null;
  if (platform === "flipkart") {
    const itm = url.pathname.match(/\/p\/(itm[a-z0-9]+)\/?$/i)?.[1];
    if (!itm || itm.toLowerCase() === "itme") return null;
    const pid = url.searchParams.get("pid");
    return pid && /^[A-Z0-9]{16}$/.test(pid) ? itm + ":" + pid : itm;
  }
  if (platform === "croma") return url.pathname.match(/\/p\/(\d{5,8})\/?$/)?.[1] ?? null;
  return url.pathname.match(/(?:^|\/)(\d{6,10})(?:\/buy)?\/?$/)?.[1] ?? null;
}

export function listingUrl(platform: Platform, id: string) {
  if (platform === "flipkart") {
    const [itm, pid] = id.split(":");
    return "https://www.flipkart.com/x/p/" + itm + (pid ? "?pid=" + pid : "");
  }
  return platform === "croma" ? "https://www.croma.com/x/p/" + id : "https://www.myntra.com/" + id;
}
