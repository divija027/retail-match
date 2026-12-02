import assert from "node:assert/strict";
import test from "node:test";
import { amazonShortUrl, amazonUrl, compareIdentity, FLIPKART, productUrl, resultFor, type CompareEvent, type Identity } from "../lib/domain.ts";
import { applyModelEvidence, rank } from "../lib/models.ts";
import { categoryOf, parseProduct } from "../lib/parse.ts";
import { compare } from "../lib/compare.ts";
import { resolveAmazonLink } from "../lib/providers.ts";

const tv: Identity = {
  name: "Samsung 43 inch Smart TV", category: "tv", brand: "Samsung", model: "UA43F5650FUXXL",
  screen: 43, ram: null, storage: null, colour: null, size: null,
};

test("Amazon URLs are validated without losing the variant", () => {
  assert.equal(amazonUrl("https://www.amazon.in/Test/dp/B0HBC8Q28H/ref=x?th=1&tag=tracking"), "https://www.amazon.in/dp/B0HBC8Q28H?th=1");
  assert.equal(amazonUrl("https://amazon.in.example.com/dp/B0HBC8Q28H"), null);
  assert.equal(amazonUrl("https://user:pass@amazon.in/dp/B0HBC8Q28H"), null);
  assert.equal(amazonUrl("https://www.amazon.in/gp/aw/d/B0HBC8Q28H"), "https://www.amazon.in/dp/B0HBC8Q28H");
  assert.equal(productUrl("https://www.flipkart.com/product/p/itme?pid=TVSHPKR7EZXKSY3J", FLIPKART)?.includes("pid="), true);
  assert.equal(productUrl("https://www.flipkart.com/search?q=sony", FLIPKART), null);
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
});

test("active-content schemes and raw markup are rejected at the URL boundary", () => {
  const listing = "https://www.amazon.in/dp/B0HBC8Q28H";
  assert.equal(amazonUrl("javascript:placeholder"), null);
  assert.equal(amazonUrl("<b>" + listing + "</b>"), null);
  assert.equal(amazonUrl(listing + "?tag=<b>text</b>"), null);
  assert.equal(amazonUrl(listing + "?tag=%3Cb%3Etext%3C%2Fb%3E"), listing);
});

test("exact model and category fields defeat generic near matches", () => {
  assert.equal(compareIdentity(tv, { ...tv, brand: "SAMSUNG" }), "match");
  assert.equal(compareIdentity(tv, { ...tv, model: "UA43F5600FUXXL" }), "mismatch");
  assert.equal(compareIdentity(tv, { ...tv, screen: null }), "unknown");
  assert.equal(compareIdentity(tv, { ...tv, screen: 32 }), "mismatch");
  const phone = { ...tv, category: "phone" as const, screen: null, model: "Galaxy A36", ram: 8, storage: 128 };
  assert.equal(compareIdentity(phone, { ...phone, storage: 256 }), "mismatch");
  const shoe = { ...tv, category: "sneakers" as const, model: "AB1234-001", colour: "Black", size: "UK 8" };
  assert.equal(compareIdentity(shoe, { ...shoe, colour: "White" }), "mismatch");
  assert.equal(compareIdentity(shoe, { ...shoe, size: "UK 9" }), "match");
});

test("Flipkart price and fee stay separate from the conditional offer", () => {
  const text = `# Samsung 43 inch Smart TV
13%
₹26,990
+₹186 Protect Promise Fee
Buy at ₹23,503
Not available for this Pincode for exchange
Choose delivery location
Brand: Samsung
Model Number: UA43F5650FUXXL
Screen Size: 43 Inches
Some additional product information to meet the minimum page length.`;
  const observed = parseProduct({ title: tv.name, text, url: "https://www.flipkart.com/tv/p/itm1234" })!;
  assert.equal(observed.offer.price, 2699000);
  assert.equal(observed.offer.fee, 18600);
  assert.equal(observed.offer.delivery, "unknown");
  assert.equal(resultFor(FLIPKART, observed, tv).status, "unverified");
});

test("Amazon buy-box amount wins over add-ons and checks the observed PIN", () => {
  const title = "Samsung 43 inch Smart TV UA43F5650FUXXL";
  const text = `# Add to your order
₹1,449
# ${title}
₹17,990 with savings
Delivering to Mumbai 400001
In stock
Free scheduled delivery tomorrow
Model Number: UA43F5650FUXXL
Screen Size: 43 Inches
{"desktop_buybox_group_1":[{"displayPrice":"₹17,990.00","priceAmount":17990.00}]}`;
  const observed = parseProduct({ title, text, url: "https://www.amazon.in/dp/B0HBC8Q28H" })!;
  assert.equal(observed.offer.price, 1799000);
  assert.equal(observed.offer.delivery, "deliverable");
  assert.equal(resultFor(FLIPKART, observed, tv).status, "in_stock");
  const stale = parseProduct({ title, text: text.replace("400001", "500001"), url: observed.url })!;
  assert.equal(stale.offer.delivery, "unknown");
});

test("Croma headings and values form facts but generic delivery leaves PIN unknown", () => {
  const text = `Store Locator
Standard Delivery Available
Enter Pincode For Delivery Estimates
## Specifications
### Manufacturer Details
* + #### Brand
  + Samsung
  + #### Model Number
  + UA43F5600FUXXL
  + #### Screen Size in Inches
  + 43 Inches`;
  const observed = parseProduct({ title: "Buy Samsung F5600F 43 inch Full HD Smart Tizen TV", text, url: "https://www.croma.com/tv/p/325251" })!;
  assert.equal(observed.identity.model, "UA43F5600FUXXL");
  assert.equal(observed.identity.screen, 43);
  assert.equal(observed.offer.delivery, "unknown");
  assert.equal(compareIdentity(tv, observed.identity), "mismatch");
  assert.equal(parseProduct({ title: "Site Maintenance", text, url: observed.url }), null);
});

test("LLM augmentations require exact evidence and cannot overwrite verified fields", () => {
  const base = { ...tv, model: null, screen: null };
  const text = "Model number UA43F5650FUXXL. Screen size 43 inches. Brand Samsung.";
  const payload = { fields: [
    { field: "model", value: "UA43F5650F", quote: "Model number UA43F5650FUXXL." },
    { field: "screen", value: "43", quote: "Screen size 43 inches." },
    { field: "brand", value: "Sony", quote: "Brand Sony." },
  ] };
  assert.deepEqual(applyModelEvidence(base, text, payload), { ...base, screen: 43 });
});

test("selected fashion size must be verified before treating an offer as purchasable", () => {
  const shoe: Identity = { ...tv, category: "sneakers", screen: null, colour: "Black", size: "UK 8" };
  const offer = { price: 324900, fee: null, stock: "in_stock" as const, delivery: "deliverable" as const,
    checkedAt: "2026-12-02T08:00:00.000Z", checkedSize: "UK 9" };
  assert.equal(resultFor(FLIPKART, { url: "", identity: shoe, offer }, shoe).status, "unverified");
  assert.equal(resultFor(FLIPKART, { url: "", identity: shoe, offer: { ...offer, checkedSize: "UK 8" } }, shoe).status, "in_stock");
});

test("a Jev failure preserves the embedding shortlist order", async t => {
  const original = { sarvam: process.env.SARVAM_API_KEY, typesafe: process.env.TYPESAFE_API_KEY, embeddings: process.env.EMBEDDINGS_ENABLED };
  t.after(() => {
    for (const [key, value] of [["SARVAM_API_KEY", original.sarvam], ["TYPESAFE_API_KEY", original.typesafe],
      ["EMBEDDINGS_ENABLED", original.embeddings]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.SARVAM_API_KEY = "test-key";
  process.env.TYPESAFE_API_KEY = "test-key";
  process.env.EMBEDDINGS_ENABLED = "true";
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException("Decision model timed out", "TimeoutError");
  });
  const hits = [
    { title: "Samsung television one", snippet: "", url: "https://www.flipkart.com/tv/p/itm0001" },
    { title: "Samsung television two", snippet: "", url: "https://www.flipkart.com/tv/p/itm0002" },
  ];
  const scored = await rank(tv, hits, {
    get: async <T,>() => [0.32, 0.35] as T,
    set: async () => {},
  }, AbortSignal.timeout(3000));
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(scored[0].url, hits[1].url);
});

test("an Amazon storefront shell is rejected even if the provider returned plenty of navigation text", () => {
  const storefront = "Amazon shopping menu, sign in, returns and orders, delivery location and generic browsing content.";
  assert.equal(parseProduct({
    url: "https://www.amazon.in/dp/B0GXBG2MNF?th=1",
    title: "Amazon.in",
    text: storefront.repeat(4),
  }), null);
});

test("books match by equivalent ISBNs and reject another edition", () => {
  const book = (isbn: string) => parseProduct({
    url: "https://www.amazon.in/dp/0140449132",
    title: "Crime & Punishment: Penguin Classics",
    text: "# Crime & Punishment: Penguin Classics\nPaperback\n" + isbn + "\n"
      + "Product details for this edition of Crime and Punishment, with an introduction and notes. Read the full publication information below.",
  })!.identity;
  const source = book("ISBN-10: 0140449132");
  assert.equal(compareIdentity(source, book("ISBN-13: 9780140449136")), "match");
  assert.equal(compareIdentity(source, book("ISBN-13: 9780140268867")), "mismatch");
  assert.equal(compareIdentity(source, book("ISBN-13: 9780140449131")), "unknown");
});

test("general products require evidence of the selected variant", () => {
  const item = (size: string, model = "C100") => parseProduct({
    url: "https://www.amazon.in/dp/B075FBG2MF",
    title: "Example Aster serum " + size,
    text: "# Example Aster serum " + size + "\nBrand: Example\nModel Number: " + model + "\n"
      + "Product details for this selected variant, including how to use it, ingredients, packaging and other manufacturer information.",
  })!.identity;
  const source = item("100 ml, Pack of 2");
  assert.equal(compareIdentity(source, item("100 mL, 2 Pack")), "match");
  assert.equal(compareIdentity(source, item("200 ml, Pack of 2")), "mismatch");
  assert.equal(compareIdentity(source, item("100 ml, Pack of 1")), "mismatch");
  assert.equal(compareIdentity(source, item("100 ml")), "unknown");
  assert.equal(compareIdentity(source, item("100 ml, Pack of 2", "N/A")), "unknown");
  assert.equal(categoryOf("Example charger for iPhone 16 Pro"), null);
  assert.equal(categoryOf("Example case for iPhone 16 Pro"), null);
  assert.equal(categoryOf("Samsung 43-inch Smart TV 2026 Voice Assistance Remote Control"), "tv");
});

test("a blocked Amazon listing can show its indexed title without claiming a price or a different ASIN", async t => {
  const keys = ["TINYFISH_API_KEY", "FIRECRAWL_API_KEY", "DATABASE_URL"] as const;
  const original = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (original[i] === undefined) delete process.env[key];
    else process.env[key] = original[i];
  }));
  process.env.TINYFISH_API_KEY = "test-key";
  delete process.env.FIRECRAWL_API_KEY;
  delete process.env.DATABASE_URL;
  const url = "https://www.amazon.in/dp/B0GXBG2MNF?th=1";
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const endpoint = new URL(input);
    if (endpoint.host === "api.fetch.tinyfish.ai") {
      return Response.json({ results: [{ url, title: "Amazon.in", text: "Amazon navigation ".repeat(15) }] });
    }
    const query = endpoint.searchParams.get("query");
    if (query === 'site:amazon.in "B0GXBG2MNF"') return Response.json({ results: [
      { url: "https://amazon.in/dp/B0GXBG2MNF", title: "Amazon.in" },
    ] });
    assert.equal(query, "B0GXBG2MNF Amazon India");
    return Response.json({ results: [
      { url: "https://amazon.in/dp/B0GXBG2MNX", title: "boAt Airdopes 223 : Amazon.in: Electronics" },
      { url: "https://amazon.in/dp/B0GXBG2MNF", title: "Amazon.in" },
      { url: "https://amazon.in/Airdopes/dp/B0GXBG2MNF",
        title: "boAt Airdopes Plus 222 (Carbon Black) : Amazon.in: Electronics", snippet: "₹799, in stock" },
    ] });
  });
  const events: CompareEvent[] = [];
  await compare(url, undefined, AbortSignal.timeout(4000), Date.now() + 4000, event => events.push(event));
  const source = events.find(event => event.type === "source")?.observation;
  assert.equal(source?.identity.name, "boAt Airdopes Plus 222 (Carbon Black)");
  assert.equal(source?.evidence, "search_index");
  assert.equal(source?.offer.price, null);
  assert.equal(source?.offer.stock, "unknown");
  assert.ok(events.some(event => event.type === "retailer" && event.result.status === "unverified"));
});

test("a home product can return an offer from a discovered retailer", async t => {
  const keys = ["DATABASE_URL", "FIRECRAWL_API_KEY", "SERPER_API_KEY", "TINYFISH_API_KEY"];
  const original = keys.map(key => process.env[key]);
  for (const key of ["DATABASE_URL", "FIRECRAWL_API_KEY", "SERPER_API_KEY"]) delete process.env[key];
  process.env.TINYFISH_API_KEY = "test-key";
  t.after(() => keys.forEach((key, i) => {
    if (original[i] === undefined) delete process.env[key];
    else process.env[key] = original[i];
  }));
  const amazon = "https://www.amazon.in/dp/B075FBG2MF";
  const store = "https://www.jiomart.com/p/homeandkitchen/aster-cooler-box/123";
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    const endpoint = new URL(input);
    if (endpoint.host === "api.fetch.tinyfish.ai") {
      const [url] = JSON.parse(init.body as string).urls;
      const title = "Aster Cooler Box 50 L";
      const text = `# ${title}
₹2,000
Delivering to Mumbai 400001
In stock
Free delivery tomorrow
Brand: Aster
Model Number: ACB-50
Insulated portable cooler box, with a durable carry handle and large capacity for food or drinks.`;
      return Response.json({ results: [{ url, title, text }] });
    }
    const query = endpoint.searchParams.get("query") ?? "";
    return Response.json({ results: query.startsWith("site:flipkart") ? [] : [
      { url: store, title: "Aster Cooler Box ACB-50 50 L" },
    ] });
  });
  const events: CompareEvent[] = [];
  await compare(amazon, undefined, AbortSignal.timeout(4000), Date.now() + 4000, event => events.push(event));
  const match = events.find(event => event.type === "retailer" && event.result.retailer.host === "jiomart.com");
  const result = match?.type === "retailer" ? match.result : undefined;
  assert.equal(result?.status, "in_stock");
  assert.equal(result?.observation?.offer.price, 200000);
  assert.equal(result?.extra, true);
});
