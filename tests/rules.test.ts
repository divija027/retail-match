import assert from "node:assert/strict";
import test from "node:test";
import { buildSource, categoryOf, memory, parseAmazonHtml, parseSpidraAmazon } from "../lib/amazon.ts";
import type { Identity } from "../lib/domain.ts";
import { grounded } from "../lib/llm.ts";
import { colourVerdict, gb, hardCheck, modelVerdict } from "../lib/match.ts";
import { parseCromaHtml, parseCromaMarkdown, parseFlipkart, parseFlipkartSearch, parseMyntra, parseMyntraSearch } from "../lib/platforms.ts";
import { noTrace } from "../lib/telemetry.ts";
import { amazonPage, flipkartPage, state } from "./fixtures.ts";

const id = (fields: Partial<Identity>): Identity => ({
  title: "", category: null, brand: "Brand", model: null, codes: [], colour: null, colourFamily: null, gender: null,
  ramGb: null, storageGb: null, screenInches: null, network: null, ...fields,
});

test("colour rule: specific names must agree, families need a consistent main colour", () => {
  const verdict = (a: string, b: string, family: string | null = null) => colourVerdict(id({ colour: a }), id({ colour: b, colourFamily: family }));
  assert.equal(verdict("Blush Red", "Rose Red"), "different");
  assert.equal(verdict("Awesome Iceblue", "Awesome Ice Blue"), "same");
  assert.equal(verdict("SHIMMER/LT COGNAC-SAIL", "Shimmer"), "same");
  assert.equal(verdict("MAUVE", "MVE"), "same");
  assert.equal(verdict("Red", "MUFRED", "Red"), "same");
  assert.equal(verdict("Black(Red)", "Black"), "same");
  assert.equal(verdict("SHIMMER/LT COGNAC-SAIL", "Off White"), "judge");
  assert.equal(verdict("Red", "Maroon"), "different");
});

test("model codes: exact or near-prefix is the same, TV codes with other digits are different", () => {
  assert.equal(modelVerdict(id({ codes: ["M9166"] }), id({ codes: ["M9166C"] })), "same");
  assert.equal(modelVerdict(id({ codes: ["IU1397"] }), id({ codes: ["IU1397"] })), "same");
  assert.equal(modelVerdict(id({ category: "tv", codes: ["K-55S25BM2"] }), id({ codes: ["K-55S25EM2"] })), "judge");
  assert.equal(modelVerdict(id({ category: "tv", codes: ["K-55S25BM2"] }), id({ codes: ["K-55S25B"] })), "different"); // 2025 vs 2024 BRAVIA 2
  assert.equal(modelVerdict(id({ category: "tv", codes: ["UA43UE86AHULXL"] }), id({ codes: ["UA43UE84AHULXL"] })), "different");
  assert.equal(modelVerdict(id({ category: "apparel", codes: ["PR679313"] }), id({ codes: ["#025-T SHIRT-BLK (RED)-P1"] })), "judge");
  // Same-shaped codes with other digits are other models in any category: Chuck Taylor Ox M9166 vs Hi M9160.
  assert.equal(modelVerdict(id({ category: "sneakers", codes: ["M9166", "M9166c-black-9"] }), id({ codes: ["M9160C"] })), "different");
  assert.equal(modelVerdict(id({ category: "phone", codes: ["V2521"] }), id({ codes: ["V2571|V2574"] })), "different");
  assert.equal(modelVerdict(id({ category: "sneakers", codes: ["HJ9198-200"] }), id({ codes: ["HJ9198-014"] })), "judge");
  assert.equal(modelVerdict(id({ category: "apparel", codes: ["687093"] }), id({ codes: ["68709349"] })), "judge");
  // The same marketed model name on both sides is the same model once the codes don't say otherwise.
  assert.equal(modelVerdict(id({ category: "phone", model: "A7 Pro 5G" }), id({ model: "A7 Pro 5G", codes: ["26020RN1AI"] })), "same");
  assert.equal(modelVerdict(id({ category: "sneakers", model: "Revolution 8" }), id({ model: "REVOLUTION 8 EASYON" })), "judge");
});

test("hard facts: storage units, RAM, 4G/5G, gender and screen size are decided in code", () => {
  const phone = id({ category: "phone", storageGb: gb("1000 GB"), ramGb: null, network: "5G" });
  assert.equal(gb("1 TB"), 1024);
  assert.deepEqual(memory("8GB + 128GB"), { ramGb: 8, storageGb: 128 });
  assert.deepEqual(memory("128 GB + 8 GB"), { ramGb: 8, storageGb: 128 });
  assert.equal(hardCheck(phone, id({ category: "phone", storageGb: 1024, ramGb: 12, network: "5G" })).ok, true);
  assert.equal(hardCheck(phone, id({ category: "phone", storageGb: 1024, network: "4G" })).ok, false);
  assert.equal(hardCheck(id({ gender: "women" }), id({ gender: "men" })).ok, false);
  assert.equal(hardCheck(id({ gender: "women" }), id({ gender: "unisex" })).ok, true);
  assert.equal(hardCheck(id({ category: "tv", screenInches: 55 }), id({ category: "tv", screenInches: 43 })).ok, false);
  assert.equal(hardCheck(id({ brand: "Levi's" }), id({ brand: "LEVIS" })).ok, true);
  assert.equal(hardCheck(id({ brand: "Xiaomi" }), id({ brand: "Redmi" })).ok, false);
});

test("an LLM-extracted name is kept only when its words appear in the listing", () => {
  assert.equal(grounded("teamLIGA Jersey", "Title: teamLIGA Men's Regular Fit Football Jersey"), "teamLIGA Jersey");
  assert.equal(grounded("Galaxy S26", "Title: Samsung Galaxy M36 5G"), null);
  assert.equal(grounded("TIRO 23 Jersey", "Title: adidas Men TIRO 23 JSY Jerseys TENABL/White L"), "TIRO 23 Jersey");
});

test("Flipkart listing: selected variant, stock, model code and variant chips", () => {
  const html = flipkartPage("MOBHEYY2PZTXHNZQ", "Samsung M36 5G (Velvet Black / Black, 128 GB) (8 GB RAM)",
    { color: "Velvet Black / Black", "storage+ram": "128 GB + 8 GB" }, "OUT_OF_STOCK", [["128 GB + 6 GB", "MOBHEYY2FCCGHYEM", "Scarcity"]], { "Model Number": "SM-M366B/DS" });
  const page = parseFlipkart(html, "itmf77ec4e8758a8")!;
  assert.equal(page.id, "itmf77ec4e8758a8:MOBHEYY2PZTXHNZQ");
  assert.equal(page.state, "out_of_stock");
  assert.deepEqual([page.identity.category, page.identity.colour, page.identity.colourFamily, page.identity.ramGb, page.identity.storageGb, page.identity.network],
    ["phone", "Velvet Black", "Black", 8, 128, "5G"]);
  assert.deepEqual(page.identity.codes, ["SM-M366B/DS"]);
  assert.deepEqual(page.variants, [{ pid: "MOBHEYY2FCCGHYEM", label: "128 GB + 6 GB", inStock: true }]);
  // Some variant pages name no selected colour; the spec table's Color is then the page's colour.
  const bare = parseFlipkart(flipkartPage("MOBHFMUHJDKZMEGE", "vivo Y31 5G (Diamond Green, 128 GB) (4 GB RAM)", {}, "IN_STOCK", [], { Color: "Diamond Green" }), "itm5337e173eced8")!;
  assert.equal(bare.identity.colour, "Diamond Green");
  const search = `<a href="/samsung-m36/p/itmf77ec4e8758a8?pid=MOBHEYY2FM76JHHA&lid=x">x</a>` + state({}, [{ id: "MOBHEYY2FM76JHHA", titles: { title: "Samsung M36 5G (Serene Green, 128 GB)" } }]);
  assert.deepEqual(parseFlipkartSearch(search).map(c => c.id), ["itmf77ec4e8758a8:MOBHEYY2FM76JHHA"]);
});

test("Myntra listing and search come from its page data; stock means any size", () => {
  const pdp = { id: 43109452, name: "Nike Revolution 8 Men's Road Running Shoes", brand: { name: "Nike" }, baseColour: "Beige",
    analytics: { gender: "Men", articleType: "Sports Shoes" }, articleAttributes: { "Collection Name": "Revolution 8" },
    flags: { outOfStock: true }, sizes: [{ available: false }], price: { discounted: 4295 } };
  const listing = parseMyntra(`<script>window.__myx = ${JSON.stringify({ pdpData: pdp })}</script>`)!;
  assert.deepEqual([listing.state, listing.identity.model, listing.identity.gender, listing.identity.category], ["out_of_stock", "Revolution 8", "men", "sneakers"]);
  const search = `<script>window.__myx = ${JSON.stringify({ searchData: { results: { products: [{ productId: 23059432, brand: "Converse", productName: "Unisex Chuck Taylor All Star Low Top Sneakers" }] } } })}</script>`;
  assert.deepEqual(parseMyntraSearch(search).map(c => [c.id, c.title]), [["23059432", "Converse Unisex Chuck Taylor All Star Low Top Sneakers"]]);
});

test("Croma: the discontinued marker and spec table decide status and identity", () => {
  const text = "Standard Delivery Available\nBuy NowAdd to Cart\n* #### Brand\n  + Sony\n* #### Model Series\n  + BRAVIA 2 II\n* #### Model Number\n  + K-55S25BM2\n* #### Television Type\n  + Smart TV\n* #### Screen Size in Inches\n  + 55 Inches\n* #### Brand Color\n  + Black";
  const live = parseCromaMarkdown({ url: "https://www.croma.com/x/p/316615", title: "Buy SONY BRAVIA 2 II 140 cm (55 inch) TV Online - Croma", text, unmatched_selectors: [".approvalStatus-span-message"] })!;
  assert.deepEqual([live.id, live.state, live.identity.category, live.identity.screenInches, live.identity.codes[0]], ["316615", "in_stock", "tv", 55, "K-55S25BM2"]);
  assert.equal(parseCromaMarkdown({ url: "https://www.croma.com/x/p/316615", title: "x", text, unmatched_selectors: null })!.state, "discontinued");
  // The first spec of each group renders with two list markers.
  const nested = "* ### Manufacturer Details\n* + #### Brand\n  + Apple\n\n\n  + #### Model Series\n  + iPhone 18 Pro\n* ### Storage Specifications\n* + #### Internal Storage\n  + 512GB";
  const iphone = parseCromaMarkdown({ url: "https://www.croma.com/x/p/324743", title: "Buy Apple iPhone 18 Pro (512GB, Silver) Online - Croma", text: nested, unmatched_selectors: [".approvalStatus-span-message"] })!;
  assert.deepEqual([iphone.identity.brand, iphone.identity.model, iphone.identity.storageGb], ["Apple", "iPhone 18 Pro", 512]);
  const html = `<script>window.__INITIAL_DATA__= {"pdpReducer":{"pdpData":{"code":"305489","name":"SAMSUNG Galaxy A55 5G (8GB RAM, 128GB, Awesome Iceblue)","approvalStatus":"discontinued","x":undefined,"classifications":[{"features":[{"name":"Brand","featureValues":[{"value":"Samsung"}]},{"name":"Mobile Type","featureValues":[{"value":"Android Smartphone"}]},{"name":"Internal Storage","featureValues":[{"value":"128GB"}]},{"name":"Cellular Technology","featureValues":[{"value":"5G"}]}]}]}}}</script>`;
  const fallback = parseCromaHtml(html)!;
  assert.deepEqual([fallback.state, fallback.identity.category, fallback.identity.storageGb, fallback.identity.network], ["discontinued", "phone", 128, "5G"]);
});

test("Amazon: a substituted page uses the linked child's values and drops the sibling's facts", async t => {
  const html = amazonPage("B0HJB3GZ2C", "B0HJBHM583", "iPhone 18 Pro (1 TB) - Black",
    { Brand: "Apple", "Model Name": "iPhone 18 Pro", "Item model number": "MJRY4HN/A", "Memory Storage Capacity": "1000 GB", "Generic Name": "iPhone" },
    { B0HJB3GZ2C: ["Silver", "512 GB"], B0HJBHM583: ["Black", "1 TB"] }, ["color_name", "size_name"], "");
  const page = parseAmazonHtml(html)!;
  assert.equal(categoryOf(page), "phone");
  t.mock.method(globalThis, "fetch", async () => new Response("{}", { status: 500 }));
  const source = await buildSource("B0HJB3GZ2C", "https://www.amazon.in/dp/B0HJB3GZ2C", page, AbortSignal.timeout(2000), noTrace);
  assert.deepEqual([source.identity.colour, source.identity.storageGb, source.identity.codes, source.note], ["Silver", 512, [], undefined]);
});

test("Amazon via Spidra: the rendered child is unknown, but a colour every child shares is still the source colour", async t => {
  const page = parseSpidraAmazon({ title: "Nike Womens Court Vision Alta Sneakers", brand: "Nike", variations: { dimensions: ["Size", "Colour"],
    options: [{ asin: "B0H3VP2MLC", values: ["6 UK", "SHIMMER/LT COGNAC-SAIL"] }, { asin: "B0H3VLFKFB", values: ["5 UK", "SHIMMER/LT COGNAC-SAIL"] }] } }, "B0GSRDSKYD")!;
  t.mock.method(globalThis, "fetch", async () => new Response("{}", { status: 500 }));
  const source = await buildSource("B0GSRDSKYD", "https://www.amazon.in/dp/B0GSRDSKYD", page, AbortSignal.timeout(2000), noTrace);
  assert.equal(source.identity.colour, "SHIMMER/LT COGNAC-SAIL");
});
