import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { amazonUrl, type Observation } from "./domain.ts";
import { parseIdentity } from "./parse.ts";

const endpoint = "https://api.spidra.io/api/scrape";
const text = z.string().max(500).nullish();
const product = z.object({
  asin: z.string().length(10),
  marketplace: z.literal("amazon.in"),
  url: z.string().max(2500),
  title: z.string().min(8).max(500),
  brand: text, modelNumber: text, partNumber: text, deliverTo: text, availability: text,
  price: z.number().nonnegative().max(100_000_000).nullish(),
  currency: text,
  buyBox: z.object({ deliveryEstimate: z.string().max(3000).nullish() }).nullish(),
  specifications: z.record(z.string().max(140), z.unknown()).nullish(),
  productCodes: z.object({ upc: text, ean: text, gtin: text, isbn10: text, isbn13: text }).nullish(),
  variations: z.object({
    dimensions: z.array(z.string().max(60)).max(10),
    options: z.array(z.object({ asin: z.string(), values: z.array(z.string().max(160)).max(10) })).max(250),
  }).nullish().catch(null),
  warnings: z.array(z.string()).nullish(),
});
const job = z.object({
  status: z.string(),
  result: z.object({
    content: z.unknown(),
    data: z.array(z.object({ structuredData: z.unknown() })).optional(),
  }).nullish(),
});

export function parseSpidra(url: string, pin: string, raw: unknown): Observation | null {
  const parsed = product.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data;
  const canonical = url.split("?")[0];
  if (item.asin.toUpperCase() !== canonical.split("/").at(-1) || amazonUrl(item.url)?.split("?")[0] !== canonical) return null;
  const facts = Object.entries(item.specifications ?? {}).slice(0, 200).flatMap(([key, value]) =>
    typeof value === "string" || typeof value === "number" ? [key + ": " + String(value).slice(0, 160)] : []);
  const selected = item.variations?.options.find(variant => variant.asin === item.asin);
  const dimensions = item.variations?.dimensions ?? [];
  const colour = selected?.values[dimensions.findIndex(value => /^colou?r$/i.test(value))];
  const size = selected?.values[dimensions.findIndex(value => /^size$/i.test(value))];
  const identity = parseIdentity(item.title, [
    ...(item.brand ? ["Brand: " + item.brand] : []),
    ...(colour ? ["Selected Colour: " + colour] : []),
    ...(size ? ["Selected Size: " + size] : []),
    ...facts,
    ...Object.entries({
      "Model Number": item.modelNumber, "Manufacturer Part Number": item.partNumber,
      "ISBN-13": item.productCodes?.isbn13, "ISBN-10": item.productCodes?.isbn10,
      GTIN: item.productCodes?.gtin, UPC: item.productCodes?.upc, EAN: item.productCodes?.ean,
    }).flatMap(([label, value]) => value ? [label + ": " + value] : []),
  ]);
  const available = item.availability?.trim() ?? "";
  const pinApplied = item.deliverTo?.match(/\b[1-9]\d{5}\b/)?.[0] === pin
    && !item.warnings?.some(warning => /deliveryZip.*not applied/i.test(warning));
  const restricted = /(?:cannot|can't|does not) (?:be )?(?:ship|deliver|dispatch)|not deliverable/i.test(available);
  const stock = /^(?:in stock\b|only \d+ left\b)/i.test(available) ? "in_stock"
    : /^(?:currently unavailable|out of stock|sold out)\b/i.test(available) ? "out_of_stock" : "unknown";
  const delivery = !pinApplied ? "unknown" : restricted ? "restricted"
    : stock === "in_stock" && item.buyBox?.deliveryEstimate ? "deliverable" : "unknown";
  return {
    url, identity,
    offer: {
      price: item.currency === "INR" && item.price != null ? Math.round(item.price * 100) : null,
      fee: null, stock, delivery, checkedSize: identity.size, checkedAt: new Date().toISOString(),
    },
  };
}

export async function spidraRead(url: string, pin: string, signal: AbortSignal) {
  const token = process.env.SPIDRA_API_KEY;
  if (!token) return null;
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const response = await fetch(endpoint, {
    method: "POST", headers, signal,
    body: JSON.stringify({ urls: [{ url, deliveryZip: pin }], output: "json" }),
  });
  if (!response.ok) return null;
  const { jobId } = z.object({ jobId: z.uuid() }).parse(await response.json());
  for (;;) {
    await delay(1100, undefined, { signal });
    const status = await fetch(endpoint + "/" + jobId, { headers, signal });
    if (!status.ok) return null;
    const { status: state, result } = job.parse(await status.json());
    if (state === "completed") return parseSpidra(url, pin, result?.data?.[0]?.structuredData ?? result?.content);
    if (state !== "active" && state !== "queued") return null;
  }
}
