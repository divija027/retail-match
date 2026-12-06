import assert from "node:assert/strict";
import test from "node:test";
import { memoryCache } from "../lib/cache.ts";
import { compare } from "../lib/compare.ts";
import { amazonShortUrl, amazonUrl, productId, type CompareEvent } from "../lib/domain.ts";
import { resolveAmazonLink } from "../lib/providers.ts";
import { noTrace } from "../lib/telemetry.ts";
import { amazonPage, flipkartPage } from "./fixtures.ts";

test("Amazon URLs are validated without losing the variant", () => {
  assert.equal(amazonUrl("amazon.in/Havells-Trimmer-Special-Guarantee-BT4001/dp/B0GNRN5619/ref=sr_1?th=1&q=trimmer"), "https://www.amazon.in/dp/B0GNRN5619?th=1");
  assert.equal(amazonUrl("amazon.in.example.com/Havells/dp/B0GNRN5619"), null);
  assert.equal(amazonUrl("https://www.amazon.in/Test/dp/B0HBC8Q28H/ref=x?th=1&tag=tracking"), "https://www.amazon.in/dp/B0HBC8Q28H?th=1");
  assert.equal(amazonUrl("https://amazon.in.example.com/dp/B0HBC8Q28H"), null);
  assert.equal(amazonUrl("https://user:pass@amazon.in/dp/B0HBC8Q28H"), null);
  assert.equal(amazonUrl("https://www.amazon.in/gp/aw/d/B0HBC8Q28H"), "https://www.amazon.in/dp/B0HBC8Q28H");
});

test("share links follow only an Amazon shortener chain that ends at an India product", async t => {
  const link = "https://amzn.in/d/link123";
  assert.equal(amazonShortUrl(link), link);
  assert.equal(amazonShortUrl(link + " https://www.amazon.in/dp/B0HBC8Q28H"), null);
  assert.equal(amazonShortUrl("https://amzn.in.example.com/d/link123"), null);
  let location = "https://www.amazon.com/dp/B0HBC8Q28H";
  const mocked = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, "manual");
    assert.ok(url === link || url === "https://amzn.to/short");
    return new Response(null, { status: 302, headers: { Location: url === link ? "https://amzn.to/short" : location } });
  });
  const signal = AbortSignal.timeout(2000);
  assert.equal(await resolveAmazonLink(link, signal), null);
  assert.equal(mocked.mock.callCount(), 2);
  location = "https://www.amazon.in/dp/B0HBC8Q28H?th=1&tag=tracking";
  assert.equal(await resolveAmazonLink(link, signal), "https://www.amazon.in/dp/B0HBC8Q28H?th=1");
});

test("only one Amazon India URL can be submitted", () => {
  const first = "https://www.amazon.in/dp/B0HBC8Q28H";
  const second = "https://www.amazon.in/dp/B0F835K3HL";
  for (const separator of ["\n", " ", "\t", ",", ""]) {
    assert.equal(amazonUrl(first + separator + second), null);
  }
  assert.equal(amazonUrl("  " + first + "  "), first);
  assert.equal(amazonUrl(first + "?tag=a%20b"), first);
  assert.equal(amazonUrl(first.replace("https://", "") + "/" + second.replace("https://", "")), null);
});

test("active-content schemes and raw markup are rejected at the URL boundary", () => {
  const listing = "https://www.amazon.in/dp/B0HBC8Q28H";
  assert.equal(amazonUrl("javascript:placeholder"), null);
  assert.equal(amazonUrl("<b>" + listing + "</b>"), null);
  assert.equal(amazonUrl(listing + "?tag=<b>text</b>"), null);
  assert.equal(amazonUrl(listing + "?tag=%3Cb%3Etext%3C%2Fb%3E"), listing);
});

test("store product ids are stable across slugs, languages and tracking parameters", () => {
  assert.equal(productId("flipkart", "https://www.flipkart.com/hi/puma-tee/p/itm83e572b3d911d?pid=TSHGZ4KKGK2VGQEB&lid=x"), "itm83e572b3d911d:TSHGZ4KKGK2VGQEB");
  assert.equal(productId("croma", "https://www.croma.com/apple-iphone-18-pro/p/324743?srsltid=x"), "324743");
  assert.equal(productId("myntra", "https://myntra.com/sports-shoes/nike/nike-revolution-8/34806266/buy"), "34806266");
  assert.equal(productId("croma", "https://croma.com/unboxed/samsung-galaxy-m36-5g-launched"), null);
});

const ASIN = "B0FDB9ZCTD";
const ITM = "itmaaaaaaaaaaaaa";
const AMAZON = amazonPage(ASIN, ASIN, "Samsung Galaxy M36 5G Mobile (Velvet Black, 8GB RAM, 128GB Storage)",
  { Brand: "Samsung", "RAM Memory Installed Size": "8 GB", "Memory Storage Capacity": "128 GB", Colour: "Velvet Black", "Item Type Name": "Smartphone" },
  { [ASIN]: ["8GB + 128GB", "Velvet Black"] }, ["size_name", "color_name"], "Electronics > Mobiles & Accessories > Smartphones");
const FLIPKART: Record<string, string> = {
  MOBAAAAAAAAAAAAA: flipkartPage("MOBAAAAAAAAAAAAA", "Samsung M36 5G (Orange Haze / Orange, 128 GB)", { color: "Orange Haze / Orange", "storage+ram": "128 GB + 8 GB" }, "OUT_OF_STOCK",
    [["Velvet Black / Black", "MOBBBBBBBBBBBBBB", "Scarcity"]]),
  MOBBBBBBBBBBBBBB: flipkartPage("MOBBBBBBBBBBBBBB", "Samsung M36 5G (Velvet Black / Black, 128 GB)", { color: "Velvet Black / Black", "storage+ram": "128 GB + 6 GB" }, "IN_STOCK",
    [["128 GB + 8 GB", "MOBCCCCCCCCCCCCC", "OutOfStock"]]),
  MOBCCCCCCCCCCCCC: flipkartPage("MOBCCCCCCCCCCCCC", "Samsung M36 5G (Velvet Black / Black, 128 GB)", { color: "Velvet Black / Black", "storage+ram": "128 GB + 8 GB" }, "OUT_OF_STOCK"),
};
const SEARCH = `<a href="/samsung-m36/p/${ITM}?pid=MOBAAAAAAAAAAAAA">x</a><script>window.__INITIAL_STATE__ = ${JSON.stringify({ a: [{ id: "MOBAAAAAAAAAAAAA", titles: { title: "Samsung M36 5G (Orange Haze, 128 GB)" } }] })};</script>`;

// Croma listings for the M36 search: each page is served by TinyFish or, when TinyFish misses it, by Firecrawl.
type CromaPages = { pages: Record<string, { colour: string; via: "tinyfish" | "firecrawl" }>; tinyfishCalls: string[][] };
const cromaName = (colour: string) => `SAMSUNG Galaxy M36 5G (8GB RAM, 128GB, ${colour})`;
const cromaSpecs = (colour: string) => [["Brand", "Samsung"], ["Mobile Type", "Android Smartphone"], ["Model Series", "Galaxy M36 5G"],
  ["Internal Storage", "128GB"], ["RAM", "8GB"], ["Brand Color", colour], ["Cellular Technology", "5G"]];

function mockProviders(t: test.TestContext, { searchesFail = false, amazon = AMAZON, identity = {} as object, croma = undefined as CromaPages | undefined } = {}) {
  const judged: string[] = [];
  for (const key of ["FIRECRAWL_API_KEY", "TAVILY_API_KEY", "SARVAM_API_KEY", "TINYFISH_API_KEY"]) {
    const saved = process.env[key];
    process.env[key] = "test";
    t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  }
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.hostname === "api.sarvam.ai") {
      const task = body.response_format.json_schema.name;
      judged.push(task);
      const content = task === "product_identity"
        ? { brand: "Samsung", model: "Galaxy M36 5G", colour: "Velvet Black", gender: null, details: "", searchNames: [], ...identity }
        : { match: 0, reason: "M36 5G is the Galaxy M36 5G" };
      return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
    }
    if (url.hostname === "api.firecrawl.dev" && url.pathname === "/v2/scrape" && String(body.url).includes("amazon.in")) {
      return Response.json({ data: { rawHtml: amazon } });
    }
    if (searchesFail && (url.pathname.startsWith("/search") || url.hostname === "api.tavily.com" || url.pathname === "/v2/search" || url.pathname === "/v2/scrape")) {
      return new Response("busy", { status: 503 });
    }
    if (url.hostname === "www.flipkart.com" && url.pathname === "/search") return new Response(SEARCH);
    if (url.hostname === "www.flipkart.com" && url.pathname === "/x/p/" + ITM) return new Response(FLIPKART[url.searchParams.get("pid") ?? "MOBAAAAAAAAAAAAA"] ?? "", { status: 200 }); // a bare itm serves its default variant
    if (url.hostname === "api.tavily.com") {
      const hits = croma && body.include_domains?.includes("croma.com") ? Object.entries(croma.pages) : [];
      return Response.json({ results: hits.map(([id, page]) => ({ url: "https://www.croma.com/samsung-m36/p/" + id, title: cromaName(page.colour) })) });
    }
    if (croma && url.hostname === "api.fetch.tinyfish.ai") {
      croma.tinyfishCalls.push(body.urls);
      return Response.json({ results: (body.urls as string[]).flatMap(page => {
        const id = page.split("/p/")[1], listing = croma.pages[id];
        return listing?.via === "tinyfish" ? [{ url: page, final_url: page, title: "Buy " + cromaName(listing.colour) + " Online - Croma",
          text: cromaSpecs(listing.colour).map(([name, value]) => `* + #### ${name}\n  + ${value}`).join("\n"), unmatched_selectors: [".approvalStatus-span-message"] }] : [];
      }) });
    }
    if (croma && url.pathname === "/v2/scrape" && String(body.url).includes("croma.com")) {
      const id = String(body.url).split("/p/")[1], listing = croma.pages[id];
      if (listing?.via !== "firecrawl") return new Response("busy", { status: 503 });
      const features = cromaSpecs(listing.colour).map(([name, value]) => ({ name, featureValues: [{ value }] }));
      return Response.json({ data: { rawHtml: `<script>window.__INITIAL_DATA__= ${JSON.stringify({ pdpReducer: { pdpData: { code: id, name: cromaName(listing.colour), approvalStatus: "approved", classifications: [{ features }] } } })}</script>` } });
    }
    if (url.pathname === "/v2/search") return Response.json({ data: { web: [] } });
    return new Response("not found", { status: 404 });
  });
  return judged;
}

test("a phone walks Flipkart's variant chips to the exact colour and memory, and Croma is honestly not listed", async t => {
  const judged = mockProviders(t);
  const events: CompareEvent[] = [];
  await compare("https://www.amazon.in/dp/" + ASIN, AbortSignal.timeout(10_000), event => events.push(event), { cache: memoryCache(), trace: noTrace });
  const results = Object.fromEntries(events.flatMap(e => e.type === "platform" ? [[e.platform, e.result]] : []));
  assert.equal(events[0].type, "source");
  assert.deepEqual(results.flipkart, { state: "out_of_stock", url: "https://www.flipkart.com/x/p/" + ITM + "?pid=MOBCCCCCCCCCCCCC",
    title: "Samsung M36 5G (Velvet Black / Black, 128 GB)", price: 16325 });
  assert.deepEqual(results.croma, { state: "not_listed" });
  assert.deepEqual(judged, ["product_identity", "same_product"]);
});

test("when every search path fails the card says Couldn't check, never Not listed", async t => {
  mockProviders(t, { searchesFail: true });
  const events: CompareEvent[] = [];
  await compare("https://www.amazon.in/dp/" + ASIN, AbortSignal.timeout(10_000), event => events.push(event), { cache: memoryCache(), trace: noTrace });
  const states = events.flatMap(e => e.type === "platform" ? [[e.platform, e.result.state]] : []);
  assert.deepEqual(Object.fromEntries(states), { flipkart: "couldnt_check", croma: "couldnt_check" });
});

test("shortlist ranking: a distinctive model word beats colour-only matches, and a stated screen size breaks ties", async () => {
  const { rank } = await import("../lib/compare.ts");
  const item = (platform: "myntra" | "flipkart", id: string, title: string, colour?: string) => ({ platform, id, url: "https://x/" + id, title, ...(colour ? { colour } : {}) });
  const identity = { title: "", codes: [], colourFamily: null, ramGb: null, storageGb: null, screenInches: null, network: null };
  const jersey = { ...identity, category: "apparel" as const, brand: "PUMA", model: "teamLIGA Jersey", colour: "Pepper Green-White", gender: "men" as const };
  const myntra = rank(jersey, [[item("myntra", "1", "Puma teamULTIMATE Men's Football Jersey", "Green"), item("myntra", "2", "Puma King Extravaganza V-Neck Jersey", "Green"),
    item("myntra", "3", "Puma teamCUP Men's Slim Fit Jersey", "Green")], [item("myntra", "4", "Puma teamLIGA Men's Regular Fit Football Jersey")]]);
  assert.equal(myntra[0].id, "4");
  const tv = { ...identity, category: "tv" as const, brand: "Sony", model: "BRAVIA 2M2", colour: null, gender: null, screenInches: 55 };
  const flipkart = rank(tv, [[item("flipkart", "itm1", "SONY BRAVIA 2M2 108 cm (43 inch) LED TV"), item("flipkart", "itm2", "SONY BRAVIA 2M2 139 cm (55 inch) LED TV")]]);
  assert.equal(flipkart[0].id, "itm2");
});

test("shoes whose Amazon colour is unknown are Couldn't check on every platform, and the source isn't cached", async t => {
  const shoe = amazonPage("B0DPHV2SVJ", "B0DPHV2SVJ", "Nike Mens Revolution 8 Running Shoes", { Brand: "Nike", Department: "Men" }, {}, [], "Shoes > Men's Shoes > Sports Shoes");
  mockProviders(t, { amazon: shoe, identity: { brand: "Nike", model: "Revolution 8", colour: null, gender: "men" } });
  const events: CompareEvent[] = [];
  const cache = memoryCache();
  await compare("https://www.amazon.in/dp/B0DPHV2SVJ", AbortSignal.timeout(10_000), event => events.push(event), { cache, trace: noTrace });
  const states = Object.fromEntries(events.flatMap(e => e.type === "platform" ? [[e.platform, e.result.state]] : []));
  assert.deepEqual(states, { flipkart: "couldnt_check", myntra: "couldnt_check" });
  assert.equal(await cache.get("source:v1:B0DPHV2SVJ"), null);
});

test("Croma pages are read in one TinyFish call, and a page TinyFish misses is read through Firecrawl", async t => {
  const croma: CromaPages = { pages: { "300001": { colour: "Velvet Black", via: "firecrawl" }, "300002": { colour: "Orange Haze", via: "tinyfish" } }, tinyfishCalls: [] };
  mockProviders(t, { croma });
  const events: CompareEvent[] = [];
  await compare("https://www.amazon.in/dp/" + ASIN, AbortSignal.timeout(10_000), event => events.push(event), { cache: memoryCache(), trace: noTrace });
  const results = Object.fromEntries(events.flatMap(e => e.type === "platform" ? [[e.platform, e.result]] : []));
  assert.deepEqual(results.croma, { state: "in_stock", url: "https://www.croma.com/x/p/300001", title: cromaName("Velvet Black") });
  assert.deepEqual(croma.tinyfishCalls.map(urls => urls.length), [2]);
});
