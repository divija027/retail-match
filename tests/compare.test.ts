import assert from "node:assert/strict";
import test from "node:test";
import { amazonShortUrl, amazonUrl, compareIdentity, FLIPKART, productUrl, resultFor, type CompareEvent, type Identity } from "../lib/domain.ts";
import { applyModelEvidence, rank } from "../lib/models.ts";
import { categoryOf, parseIdentity, parseProduct } from "../lib/parse.ts";
import { compare } from "../lib/compare.ts";
import { resolveAmazonLink, search } from "../lib/providers.ts";
import { parseSpidra } from "../lib/spidra.ts";

const tv: Identity = {
  name: "Samsung 43 inch Smart TV", category: "tv", brand: "Samsung", model: "UA43F5650FUXXL",
  screen: 43, ram: null, storage: null, colour: null, size: null,
};

test("Amazon URLs are validated without losing the variant", () => {
  assert.equal(amazonUrl("amazon.in/Havells-Trimmer-Special-Guarantee-BT4001/dp/B0GNRN5619/ref=sr_1?th=1&q=trimmer"), "https://www.amazon.in/dp/B0GNRN5619?th=1");
  assert.equal(amazonUrl("amazon.in.example.com/Havells/dp/B0GNRN5619"), null);
  assert.equal(amazonUrl("https://www.amazon.in/Test/dp/B0HBC8Q28H/ref=x?th=1&tag=tracking"), "https://www.amazon.in/dp/B0HBC8Q28H?th=1");
  assert.equal(amazonUrl("https://amazon.in.example.com/dp/B0HBC8Q28H"), null);
  assert.equal(amazonUrl("https://user:pass@amazon.in/dp/B0HBC8Q28H"), null);
  assert.equal(amazonUrl("https://www.amazon.in/gp/aw/d/B0HBC8Q28H"), "https://www.amazon.in/dp/B0HBC8Q28H");
  assert.equal(productUrl("https://www.flipkart.com/product/p/itme?pid=TVSHPKR7EZXKSY3J", FLIPKART)?.includes("pid="), true);
  assert.equal(productUrl("https://www.flipkart.com/search?q=sony", FLIPKART), null);
});

test("Havells trimmer model labels resolve without chopping model suffixes", () => {
  const url = "https://www.flipkart.com/havells/p/itmf6f0ee995ef43";
  const title = "HAVELLS Beard & Hair Trimmer|2-in-1 Special Blade|TypeC Fast Charge|BT4001 Trimmer 90 min Runtime";
  const text = "# " + title + "\n₹699\nBrand: HAVELLS\nModel Number: Beard & Hair Trimmer|2-in-1 Special Blade|TypeC Fast Charge|BT4001\n"
    + "Brand Color: Black\nIn The Box: Trimmer, four beard combs, two hair combs, one brush, one oil bottle and a USB cable.";
  const exact = parseProduct({ url, text, title })!.identity;
  const different = parseProduct({ url, text: text.replaceAll("BT4001", "BT4001A"), title: title.replace("BT4001", "BT4001A") })!.identity;
  assert.equal(exact.model, "BT4001");
  assert.equal(different.model, "BT4001A");
  assert.equal(compareIdentity(exact, different), "mismatch");
});

test("the public Power Play NXT name remains available alongside the Amazon variant SKU", () => {
  const url = "https://www.amazon.in/dp/B0D2HFN2N1";
  const title = "Bombay Shaving Company Power Play NXT Trimmer for Men";
  const sku = "APPLIANCES_BEARD_TRIMMER_PWR_PLAYNXT_BL";
  const source = parseSpidra(url, "400001", {
    asin: "B0D2HFN2N1", marketplace: "amazon.in", url, title, brand: "Bombay Shaving Company",
    modelNumber: sku, specifications: { Colour: "Blue" },
  })!.identity;
  assert.equal(source.model, sku);
  assert.equal(source.modelName, "Power Play NXT");
  const listing = (label: string) => parseProduct({ url: "https://www.bigbasket.com/pd/40344198/trimmer/",
    title: label, text: "# " + label + "\nBrand: Bombay Shaving Company\n"
      + "The trimmer includes a detachable blade, multiple comb attachments, a charging cable and a product guide.",
  })!.identity;
  assert.equal(compareIdentity(source, listing(title + " - Green")), "mismatch");
  assert.equal(compareIdentity(source, listing(title)), "unknown");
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

test("retailer queries use Firecrawl with India localization", async t => {
  const previous = process.env.FIRECRAWL_API_KEY;
  const previousTiny = process.env.TINYFISH_API_KEY;
  process.env.FIRECRAWL_API_KEY = "test-key";
  process.env.TINYFISH_API_KEY = "fallback-key";
  t.after(() => {
    if (previous === undefined) delete process.env.FIRECRAWL_API_KEY;
    else process.env.FIRECRAWL_API_KEY = previous;
    if (previousTiny === undefined) delete process.env.TINYFISH_API_KEY;
    else process.env.TINYFISH_API_KEY = previousTiny;
  });
  const dork = 'site:flipkart.com Havells "BT4001"';
  let foundExact = true;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const endpoint = new URL(input);
    if (endpoint.hostname === "api.search.tinyfish.ai") {
      assert.equal(endpoint.searchParams.get("location"), "IN");
      assert.equal(endpoint.searchParams.get("query"), dork);
      return Response.json({ results: [{ title: "Havells BT4001 fallback", url: "https://www.flipkart.com/trimmer/p/itm123" }] });
    }
    assert.equal(input, "https://api.firecrawl.dev/v2/search");
    const body = JSON.parse(init.body as string);
    assert.equal(body.query, dork);
    assert.equal(body.location, "India");
    assert.equal(body.country, "IN");
    return Response.json({ success: true, data: { web: [
      { title: foundExact ? "HAVELLS BT4001" : "HAVELLS BT4001A",
        url: "https://www.flipkart.com/trimmer/p/itmf6f0ee995ef43", description: "Beard trimmer" },
    ] } });
  });
  const [hit] = await search(dork, AbortSignal.timeout(2000));
  assert.equal(hit?.title, "HAVELLS BT4001");
  assert.equal(hit?.snippet, "Beard trimmer");
  foundExact = false;
  assert.equal((await search(dork, AbortSignal.timeout(2000)))[0]?.title, "Havells BT4001 fallback");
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
  const custom = parseProduct({ title, text: text.replace("400001", "500001"), url: observed.url }, undefined, "500001")!;
  assert.equal(custom.offer.delivery, "deliverable");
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

test("boAt titles identify the marketed model and distinguish neighboring numbers and colours", () => {
  const source = parseProduct({
    url: "https://www.amazon.in/dp/B0GXBG2MNF?th=1",
    title: "boAt 2026 Launch Airdopes Plus 222 with Spatial Audio (Carbon Black)",
    text: "Product information for Carbon Black.\nModel Number: PP0076\nBrand: boAt\nNumber of Items: 1\n"
      + "Manufacturer information. Includes the earbuds, wireless charging case, USB cable, product manual and warranty documents.",
  })!.identity;
  const candidate = (name: string, colour: string) => parseProduct({
    url: "https://www.boat-lifestyle.com/products/boat-airdopes-plus-222",
    title: name,
    text: "Brand: boAt\nChoose your color: " + colour + "\n"
      + "Manufacturer information. Includes the earbuds with a charging case, USB cable, product manual and warranty documents."
      + " Store page with the specifications.",
  })!.identity;
  assert.equal(compareIdentity(source, candidate("boAt Airdopes Plus 222 | Wireless Earbuds", "Carbon Black")), "match");
  assert.equal(compareIdentity(source, candidate("boAt Airdopes Plus 223 | Wireless Earbuds", "Carbon Black")), "mismatch");
  assert.equal(compareIdentity(source, candidate("boAt Airdopes Plus 222 | Wireless Earbuds", "Ivory White")), "mismatch");
});

const earbudsUrl = "https://www.amazon.in/dp/B0GXBG2MNF?th=1";
const earbudsTitle = "boAt 2026 Launch Airdopes Plus 222 with Spatial Audio (Carbon Black)";
const nativeEarbuds = {
  asin: "B0GXBG2MNF", marketplace: "amazon.in", url: earbudsUrl, title: earbudsTitle, brand: "boAt",
  price: 799, currency: "INR", availability: "In stock", deliverTo: "Bengaluru 560001",
  buyBox: { deliveryEstimate: "FREE delivery tomorrow" },
  specifications: { "Model Number": "PP0076", "Number of Items": "1" },
  variations: { dimensions: ["Colour"], options: [
    { asin: "B0GXBG2MNX", values: ["Ivory White"] }, { asin: "B0GXBG2MNF", values: ["Carbon Black"] },
  ] },
};

test("Spidra pins the Amazon offer to the requested market, ASIN and delivery location", () => {
  const amazon = parseSpidra(earbudsUrl, "560001", nativeEarbuds);
  assert.equal(amazon?.identity.model, "Airdopes Plus 222");
  assert.equal(amazon?.identity.colour, "Carbon Black");
  assert.equal(amazon?.offer.price, 79900);
  assert.equal(amazon?.offer.delivery, "deliverable");
  assert.equal(parseSpidra(earbudsUrl, "400001", nativeEarbuds)?.offer.delivery, "unknown");
  assert.equal(parseSpidra(earbudsUrl, "560001", { ...nativeEarbuds, asin: "B0GXBG2MNX" }), null);
  assert.equal(parseSpidra(earbudsUrl, "560001", { ...nativeEarbuds, currency: "USD" })?.offer.price, null);
});

test("the boAt dork surfaces the exact official variant, with Spidra confirming Amazon afterward", async t => {
  const keys = ["SPIDRA_API_KEY", "TINYFISH_API_KEY", "DATABASE_URL", "FIRECRAWL_API_KEY"] as const;
  const original = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (original[i] === undefined) delete process.env[key];
    else process.env[key] = original[i];
  }));
  process.env.SPIDRA_API_KEY = "test-key";
  process.env.TINYFISH_API_KEY = "test-key";
  for (const key of keys.slice(2)) delete process.env[key];
  const store = "https://www.boat-lifestyle.com/products/boat-airdopes-plus-222";
  const storefront = {
    title: "boAt Airdopes Plus 222 | Wireless Earbuds",
    options: [{ name: "Color", position: 1 }],
    variants: [
      { id: 123, options: ["Ivory White"], barcode: "8905650132502", price: 99900, available: true },
      { id: 124, options: ["Carbon Black"], barcode: "8905650132496", price: 79900, available: false, option_backup: "black" },
    ],
  };
  const queries: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    const endpoint = new URL(input);
    if (endpoint.host === "api.spidra.io" && init.method === "POST") {
      assert.equal(JSON.parse(init.body as string).urls[0].deliveryZip, "560001");
      return Response.json({ jobId: "550e8400-e29b-41d4-a716-446655440000" }, { status: 202 });
    }
    if (endpoint.host === "api.spidra.io") return Response.json({ status: "completed", result: { content: nativeEarbuds } });
    if (endpoint.host === "api.fetch.tinyfish.ai") {
      const urls = JSON.parse(init.body as string).urls;
      if (urls[0] === store + ".js?country=IN&currency=INR") return Response.json({ results: [
        { url: urls[0], text: JSON.stringify(storefront).replace(/_/g, "\\_") },
      ] });
      assert.deepEqual(urls, [earbudsUrl]);
      return Response.json({ results: [{ url: earbudsUrl, title: "Amazon.in", text: "Amazon navigation ".repeat(15) }] });
    }
    if (endpoint.host === "www.boat-lifestyle.com") {
      assert.equal(endpoint.pathname, "/products/boat-airdopes-plus-222.js");
      return new Response(null, { status: 403 });
    }
    const query = endpoint.searchParams.get("query") ?? "";
    queries.push(query);
    if (query.includes("B0GXBG2MNF")) return Response.json({ results: [{ url: earbudsUrl, title: earbudsTitle }] });
    if (query.startsWith("site:boat-lifestyle.com")) return Response.json({ results: [{ url: store, title: "boAt Airdopes Plus 222" }] });
    if (query.startsWith("site:flipkart.com")) return Response.json({ results: [
      { url: "https://www.flipkart.com/plus-223/p/itm123", title: "boAt Airdopes Plus 223" },
      { url: "https://www.flipkart.com/plus-223-spatial-audio/p/itm456", title: "boAt Airdopes Plus 223, Spatial Audio" },
    ] });
    return Response.json({ results: [] });
  });
  const events: CompareEvent[] = [];
  await compare(earbudsUrl, undefined, AbortSignal.timeout(6000), Date.now() + 6000, event => events.push(event), "560001");
  assert.ok(queries.includes('site:boat-lifestyle.com "Airdopes Plus 222"'));
  const sources = events.filter(event => event.type === "source");
  assert.equal(sources[0]?.observation.evidence, "search_index");
  assert.equal(sources.at(-1)?.observation.offer.price, 79900);
  const offers = events.filter(event => event.type === "retailer").map(event => event.result);
  const official = offers.filter(result => result.retailer.host === "boat-lifestyle.com");
  assert.equal(official[0]?.status, "unverified");
  assert.equal(official.at(-1)?.status, "out_of_stock");
  assert.equal(official.at(-1)?.observation?.url, store + "?variant=124");
  assert.equal(official.at(-1)?.observation?.offer.price, 79900);
  const flipkart = offers.find(result => result.retailer.host === FLIPKART.host);
  assert.equal(flipkart?.status, "not_listed");
  assert.deepEqual(flipkart.similar, [{ title: "boAt Airdopes Plus 223", url: "https://www.flipkart.com/plus-223/p/itm123" }]);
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
    if (!query?.includes("B0GXBG2MNF")) return Response.json({ results: [] });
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
  assert.ok(events.some(event => event.type === "retailer" && event.result.status === "not_listed" && !event.result.observation));
});

test("a home product can return an offer from a discovered retailer", async t => {
  const keys = ["DATABASE_URL", "FIRECRAWL_API_KEY", "TINYFISH_API_KEY"];
  const original = keys.map(key => process.env[key]);
  for (const key of ["DATABASE_URL", "FIRECRAWL_API_KEY"]) delete process.env[key];
  process.env.TINYFISH_API_KEY = "test-key";
  t.after(() => keys.forEach((key, i) => {
    if (original[i] === undefined) delete process.env[key];
    else process.env[key] = original[i];
  }));
  const amazon = "https://www.amazon.in/dp/B075FBG2MF";
  const store = "https://www.jiomart.com/p/homeandkitchen/aster-cooler-box/123";
  const other = "https://www.aster-store.in/products/aster-cooler-box-acb-50";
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
      { url: other, title: "Aster Cooler Box ACB-50 50 L" },
    ] });
  });
  const events: CompareEvent[] = [];
  await compare(amazon, undefined, AbortSignal.timeout(4000), Date.now() + 4000, event => events.push(event));
  const match = events.find(event => event.type === "retailer" && event.result.retailer.host === "jiomart.com");
  const result = match?.type === "retailer" ? match.result : undefined;
  assert.equal(result?.status, "in_stock");
  assert.equal(result?.observation?.offer.price, 200000);
  assert.equal(result?.extra, true);
  assert.ok(events.some(event => event.type === "retailer" && event.result.observation?.url === other));
});

test("open discovery searches the whole web instead of dorking one store at a time", async t => {
  const keys = ["TINYFISH_API_KEY", "FIRECRAWL_API_KEY", "SPIDRA_API_KEY", "DATABASE_URL"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  delete process.env.TINYFISH_API_KEY;
  delete process.env.SPIDRA_API_KEY;
  delete process.env.DATABASE_URL;
  process.env.FIRECRAWL_API_KEY = "test-key";
  const amazon = "https://www.amazon.in/dp/B0D2HFN2N1";
  const bigbasket = "https://www.bigbasket.com/pd/40344198/bombay-shaving-company-power-play-nxt-beard-trimmer-90-min-runtime-type-c-charging-1-pc/";
  const queries: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    const endpoint = new URL(input);
    if (endpoint.pathname === "/v2/scrape") {
      return Response.json({ data: { markdown: "", metadata: { statusCode: 404, url: JSON.parse(init.body as string).url } } });
    }
    assert.equal(endpoint.hostname, "api.firecrawl.dev");
    const body = JSON.parse(init.body as string);
    queries.push(body.query);
    if (body.query === 'site:amazon.in "B0D2HFN2N1"') return Response.json({ success: true, data: { web: [
      { url: amazon, title: "Bombay Shaving Company Power Play NXT Trimmer for Men" },
    ] } });
    if (body.query.startsWith("site:")) return Response.json({ success: true, data: { web: [
      { url: "https://www.bombayshavingcompany.com/collections/all-trimmers-bsc", title: "Trimmers" },
    ] } });
    if (body.query.includes("-site:")) return Response.json({ success: true, data: { web: [
      { url: "https://www.google.com/goto?url=opaque", title: "Bombay Shaving Company Power Play NXT Beard Trimmer" },
    ] } });
    return Response.json({ success: true, data: { web: [
      { url: bigbasket, title: "Bombay Shaving Company Power Play NXT Beard Trimmer, 1 pc" },
    ] } });
  });
  const events: CompareEvent[] = [];
  await compare(amazon, undefined, AbortSignal.timeout(5000), Date.now() + 5000, event => events.push(event));
  assert.ok(queries.every(query => !query.includes("-site:")));
  const global = queries.find(query => query.startsWith('"Power Play NXT"'));
  assert.ok(global && !global.includes("site:"));
  const found = events.find(event => event.type === "retailer" && event.result.retailer.host === "bigbasket.com");
  assert.equal(found?.type, "retailer");
  assert.equal(found.result.extra, true);
  assert.equal(found.result.listing?.url, bigbasket);
});

test("open discovery recovers a missed BigBasket link and verifies the official variant after Spidra", async t => {
  const keys = ["TINYFISH_API_KEY", "FIRECRAWL_API_KEY", "SPIDRA_API_KEY", "DATABASE_URL"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  for (const key of keys.slice(0, 3)) process.env[key] = "test-key";
  delete process.env.DATABASE_URL;
  const url = "https://www.amazon.in/dp/B0D2HFN2N1";
  const title = "Bombay Shaving Company Power Play NXT Trimmer for Men";
  const sku = "APPLIANCES_BEARD_TRIMMER_PWR_PLAYNXT_BL";
  const store = "https://www.bombayshavingcompany.com/products/power-play-nxt-beard-trimmer-1";
  const bigbasket = "https://www.bigbasket.com/pd/40344198/bombay-shaving-company-power-play-nxt-beard-trimmer-1-pc/";
  const green = "https://www.vijaysales.com/p/230867/bombay-shaving-company-power-play-nxt-beard-trimmer-green";
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    const endpoint = new URL(input);
    if (endpoint.host === "api.spidra.io" && init.method === "POST") {
      return Response.json({ jobId: "550e8400-e29b-41d4-a716-446655440000" }, { status: 202 });
    }
    if (endpoint.host === "api.spidra.io") return Response.json({ status: "completed", result: { content: {
      asin: "B0D2HFN2N1", marketplace: "amazon.in", url, title, modelNumber: sku, brand: "Bombay Shaving Company",
      specifications: { Colour: "Blue" }, price: 608, currency: "INR",
    } } });
    if (endpoint.host === "api.fetch.tinyfish.ai") {
      const [asked] = JSON.parse(init.body as string).urls;
      return Response.json({ results: asked === url ? [{ url, title, text: "# " + title + "\n\nBrand: Bombay Shaving Company\n\nColour: Blue\n\n"
        + "Cordless rechargeable trimmer with Type-C charging, comb attachments, and product details for personal grooming." }] : [] });
    }
    if (endpoint.host === "www.bombayshavingcompany.com") return Response.json({ title: "Power Play NXT Beard Trimmer",
      options: [{ name: "Title", position: 1 }],
      variants: [{ id: 123, options: ["Default Title"], sku, price: 59900, available: true }],
    });
    if (endpoint.pathname !== "/v2/search") return Response.json({ results: [] }, { status: 404 });
    const { query } = JSON.parse(init.body as string);
    const hits = query.startsWith("site:bigbasket.com") ? [bigbasket] : query === 'site:bombayshavingcompany.com "Power Play NXT"' ? [store]
      : query.startsWith("site:") ? [] : [green, store];
    return Response.json({ success: true, data: { web: hits.map(url => ({ url, title })) } });
  });
  const events: CompareEvent[] = [];
  await compare(url, undefined, AbortSignal.timeout(6000), Date.now() + 6000, event => events.push(event));
  const results = events.filter(event => event.type === "retailer").map(event => event.result);
  assert.equal(events.find(event => event.type === "source")?.observation.identity.model, "Power Play NXT");
  assert.ok(!results.some(result => result.retailer.host === "vijaysales.com"));
  assert.equal(results.find(result => result.retailer.host === "bigbasket.com")?.listing?.url, bigbasket);
  const official = results.filter(result => result.retailer.host === "bombayshavingcompany.com").at(-1);
  assert.equal(official?.observation?.url, store + "?variant=123");
  assert.equal(official?.observation?.offer.price, 59900);
  assert.equal(official?.observation?.offer.delivery, "unknown");
});

test("an exact Zepto model in the product URL survives a blocked retailer read", async t => {
  const keys = ["TINYFISH_API_KEY", "FIRECRAWL_API_KEY", "SPIDRA_API_KEY", "DATABASE_URL"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  process.env.TINYFISH_API_KEY = "test-key";
  for (const key of keys.slice(1)) delete process.env[key];
  const amazon = "https://www.amazon.in/dp/B0GNRN5619";
  const zepto = "https://www.zepto.com/pn/havells-beard-hair-trimmer-bt4001/pvid/db28f010-2f32-4347-a1f6-fe720e1879c7";
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    const endpoint = new URL(input);
    if (endpoint.host === "api.fetch.tinyfish.ai") {
      const [url] = JSON.parse(init.body as string).urls;
      const title = "Havells BT4001 Beard & Hair Trimmer";
      return Response.json({ results: url === amazon ? [{
        url, title, text: "# " + title + "\n₹599\nBrand: Havells\nModel Number: BT4001\nColour: Black\n"
          + "Product details for the trimmer, including the combs, guard sizes, power source, battery runtime and accessories.",
      }] : [] });
    }
    assert.equal(endpoint.searchParams.get("location"), "IN");
    const query = endpoint.searchParams.get("query") ?? "";
    return Response.json({ results: query === 'site:zepto.com "BT4001"' ? [{
      title: "Havells Beard & Hair Trimmer - Buy at ₹699 Online", url: zepto + "?srsltid=tracking",
    }] : [] });
  });
  const events: CompareEvent[] = [];
  await compare(amazon, undefined, AbortSignal.timeout(4500), Date.now() + 4500, event => events.push(event));
  const found = events.find(event => event.type === "retailer" && event.result.retailer.host === "zepto.com");
  assert.equal(found?.type, "retailer");
  assert.equal(found.result.listing?.url, zepto);
  assert.equal(found.result.status, "unverified");
  assert.equal(found.result.listing?.price, undefined);
});

test("watch codes distinguish variants and a watch category label cannot turn accessories into matches", () => {
  const casio = parseIdentity("Casio A-158WA-1Q Digital Watch D011", []);
  assert.equal(compareIdentity(casio, parseIdentity("CASIO A158WA-1DF Digital Watch D011", [])), "match");
  assert.equal(compareIdentity(casio, parseIdentity("CASIO A-158WA-1Q Digital Watch D013", [])), "mismatch");
  assert.equal(compareIdentity(casio, parseIdentity("CASIO A158WA-1DF Watch", [])), "unknown");
  assert.equal(parseIdentity("Watch Strap for Casio A-158WA-1Q D011", ["Product Type: Watch", "Brand: Casio"]).category, null);
});

test("a Casio comparison finds the public model, keeps Amazon’s page price and checks actual watch listings", async t => {
  const keys = ["TINYFISH_API_KEY", "FIRECRAWL_API_KEY", "SPIDRA_API_KEY", "DATABASE_URL"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  for (const key of keys.slice(0, 3)) process.env[key] = "test-key";
  delete process.env.DATABASE_URL;
  const url = "https://www.amazon.in/dp/B000GAYQJ0";
  const title = "Casio Vintage A-158WA-1Q Digital Grey Dial Unisex Watch Silver Metal Strap (D011)";
  const casio = "https://www.casio.com/in/watches/casio/product.A158WA-1/";
  const myntra = "https://www.myntra.com/watches/casio/casio-vintage-men-watch-d011-a-158wa-1q/251023/buy";
  const flipkart = "https://www.flipkart.com/casio-a-158wa-1df-digital-watch-d011/p/itmf3zhdga85ghju";
  const accessory = "https://www.flipkart.com/casio-screen-guard/p/itm123";
  const dial = "CASIO A158WA-1DF Digital Watch D011";
  const padded = "\n\nMade with a stainless steel band and adjustable clasp. It has a digital display, quartz movement, and a two year limited manufacturer warranty.";
  const queries: string[] = [];
  const fetched: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    const endpoint = new URL(input);
    if (endpoint.host === "api.spidra.io" && init.method === "POST") {
      return Response.json({ jobId: "550e8400-e29b-41d4-a716-446655440000" }, { status: 202 });
    }
    if (endpoint.host === "api.spidra.io") return Response.json({ status: "completed", result: { content: {
      asin: "B000GAYQJ0", url, marketplace: "amazon.in", title, brand: "Casio", modelNumber: "451252",
      availability: "Currently unavailable", deliverTo: "Mumbai 400001",
    } } });
    if (endpoint.hostname === "www.myntra.com") return new Response(null, { status: 403 });
    const body = endpoint.host === "api.search.tinyfish.ai" ? {} : JSON.parse(init.body as string);
    if (endpoint.pathname === "/v2/scrape") {
      if (body.url === myntra) return Response.json({ data: { metadata: { url: myntra, title: "Casio Vintage A-158WA-1Q Watch D011" },
        markdown: "# Casio Vintage A-158WA-1Q Watch D011\n\n**Selling Price** Rs. 1895\n\nADD TO BAG" + padded } });
      if (body.url === flipkart && body.maxAge > 0) return Response.json({ data: { metadata: { url: flipkart, title: dial },
        markdown: "# " + dial + "\n\n₹1,195\n\nBuy at ₹956\n\nStyle Code: D011" + padded } });
      if (body.url === casio) return Response.json({ data: { metadata: { url: casio, title: "A158WA-1 | CASIO INDIA" },
        markdown: "# A158WA-1\n\nMRP ₹1,895\n\nIndian Product Code\n\nD011" + padded } });
      return new Response(null, { status: 404 });
    }
    if (endpoint.host === "api.fetch.tinyfish.ai") {
      const [asked] = body.urls;
      fetched.push(asked);
      if (asked === url) return Response.json({ results: [{ url, title: "Casio Vintage A-158WA-1Q Digital Watch",
        text: "Items you recently viewed\n₹299\n\n# " + title + "\n\n₹1,893.00\n\nM.R.P.: ₹1,895.00\n\nModel Number: 451252" + padded }] });
      return Response.json({ results: [] });
    }
    if (endpoint.host === "api.search.tinyfish.ai") return Response.json({ results: [] });
    const { query, location } = body;
    assert.equal(location, "India");
    queries.push(query);
    const web = query.startsWith("site:flipkart.com") ? [
      { url: accessory, title: "Screen Guard for Casio A-158WA-1Q Digital Watch D011" }, { url: flipkart.replace("www.", ""), title: dial },
    ] : query.startsWith("site:myntra.com") ? [{ url: myntra, title: "Buy Casio Vintage Series A 158WA 1Q Grey Digital Dial Metal D011 - Accessories for Men" }]
      : [{ url: casio, title: "A158WA-1 | CASIO INDIA" }];
    return Response.json({ success: true, data: { web } });
  });
  const events: CompareEvent[] = [];
  await compare(url, undefined, AbortSignal.timeout(6000), Date.now() + 6000, event => events.push(event));
  const source = events.filter(e => e.type === "source").at(-1)?.observation;
  assert.equal(source?.identity.model, "A-158WA-1Q");
  assert.equal(source?.offer.stock, "out_of_stock");
  assert.equal(source?.offer.price, null);
  assert.equal(source?.offer.pagePrice, 189300);
  assert.ok(queries.some(query => query.includes('"D011"') && !query.includes("site:")));
  assert.ok(queries.every(query => !query.includes("451252")));
  assert.ok(!fetched.includes(accessory));
  const results = events.filter(e => e.type === "retailer").map(e => e.result);
  assert.equal(results.filter(result => result.retailer.host === "flipkart.com").at(-1)?.observation?.offer.price, 119500);
  assert.equal(results.filter(result => result.retailer.host === "myntra.com").at(-1)?.observation?.offer.price, 189500);
  assert.equal(results.filter(result => result.retailer.host === "myntra.com").at(-1)?.observation?.offer.stock, "in_stock");
  const official = results.filter(result => result.retailer.host === "casio.com").at(-1)?.observation?.offer;
  assert.equal(official?.price, null);
  assert.equal(official?.mrp, 189500);
});
