import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { compare } from "../lib/compare.ts";
import type { CompareEvent } from "../lib/domain.ts";
import { productQuery } from "../lib/models.ts";
import { parseIdentity } from "../lib/parse.ts";
import { search } from "../lib/providers.ts";

test("the India top five and the default Flipkart search share one match check per listing", async t => {
  const keys = ["FIRECRAWL_API_KEY", "TINYFISH_API_KEY", "SPIDRA_API_KEY", "SARVAM_API_KEY", "DATABASE_URL"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  for (const key of keys) delete process.env[key];
  process.env.FIRECRAWL_API_KEY = "test";
  process.env.SARVAM_API_KEY = "test";

  const amazon = "https://www.amazon.in/dp/B000GAYQJ0";
  const pages = ["https://www.flipkart.com/casio-vintage-watch/p/itm123abcd",
    ...[2, 3, 4, 5, 6].map(n => `https://shop-${n}.in/items/sku-${n}.html`)];
  const flipkartOnly = "https://www.flipkart.com/casio-vintage-d011-watch/p/itm456abcd";
  const title = "Casio Vintage A-158WA-1Q Digital Watch D011";
  const query = "Casio Vintage A-158WA-1Q D011";
  const searches: { query: string; location: string; country: string; limit: number }[] = [];
  const reads: string[] = [];
  let modelCalls = 0;
  const scraped = new Set<string>();
  const readsStarted = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    const body = JSON.parse(String(init?.body));
    if (url.hostname === "api.sarvam.ai") {
      assert.deepEqual(reads, [amazon]);
      modelCalls++;
      return Response.json({ choices: [{ message: { content: JSON.stringify({ query }) } }] });
    }
    assert.equal(url.hostname, "api.firecrawl.dev");
    if (url.pathname === "/v2/search") {
      searches.push(body);
      const hits = body.query.startsWith("site:flipkart.com ")
        ? [pages[0] + "?utm_source=search", flipkartOnly, "https://other-shop.in/item.html"] : pages;
      return Response.json({ success: true, data: { web: hits.map(url => ({ url, title: "Casio watch" })) } });
    }
    assert.equal(url.pathname, "/v2/scrape");
    reads.push(body.url);
    if (body.url !== amazon) {
      scraped.add(body.url);
      if (scraped.size === 6) readsStarted.resolve();
      await readsStarted.promise;
    }
    if (body.url === pages[2]) return new Response(null, { status: 403 });
    const product = body.url === pages[1] ? "Casio A168WA-1 Digital Watch D013" : title;
    return Response.json({ data: { metadata: { title: product, url: body.url }, markdown: `# ${product}\n\n₹1,895\n\nIn stock\n\nA stainless steel wristwatch with an adjustable clasp, digital display, quartz movement, stopwatch, and manufacturer warranty.` } });
  });

  const events: CompareEvent[] = [];
  await Promise.race([
    compare(amazon, AbortSignal.timeout(2200), event => events.push(event)),
    new Promise<void>((_, reject) => { const timer = setTimeout(() => reject(Error("The retailer reads did not start together")), 2500); timer.unref(); }),
  ]);
  assert.equal(modelCalls, 1);
  assert.deepEqual(searches.map(({ query, location, country, limit }) => ({ query, location, country, limit })),
    [{ query, location: "India", country: "IN", limit: 5 }, { query: "site:flipkart.com " + query, location: "India", country: "IN", limit: 5 }]);
  assert.deepEqual([...scraped].sort(), [...pages.slice(0, 5), flipkartOnly].sort());
  assert.equal(reads.filter(url => url === pages[0]).length, 1);
  const matches = events.filter(e => e.type === "retailer").map(e => e.result.observation?.url);
  assert.deepEqual(matches.sort(), [pages[0], pages[3], pages[4], flipkartOnly].sort());
});

test("a pending Flipkart search does not block a verified web match and reports its failure", async t => {
  const keys = ["FIRECRAWL_API_KEY", "TINYFISH_API_KEY", "SPIDRA_API_KEY", "SARVAM_API_KEY", "DATABASE_URL"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  for (const key of keys) delete process.env[key];
  process.env.FIRECRAWL_API_KEY = "test";

  const amazon = "https://www.amazon.in/dp/B000GAYQJ0";
  const retailer = "https://shop.in/watches/casio-d011";
  const title = "Casio Vintage A-158WA-1Q Digital Watch D011";
  const flipkart = Promise.withResolvers<Response>();
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(input);
    const { query, url } = JSON.parse(String(init?.body));
    if (pathname === "/v2/search") {
      if (query.startsWith("site:flipkart.com ")) return flipkart.promise;
      return Response.json({ success: true, data: { web: [{ url: retailer }] } });
    }
    return Response.json({ data: { metadata: { title, url },
      markdown: `# ${title}\n\n₹1,895\n\nIn stock\n\nA stainless steel wristwatch with an adjustable clasp, digital display, quartz movement, stopwatch, and manufacturer warranty.` } });
  });

  const events: CompareEvent[] = [];
  const compared = compare(amazon, AbortSignal.timeout(2500), event => events.push(event));
  await setImmediate();
  const beforeFlipkartFinishes = events.map(event => event.type);
  flipkart.resolve(new Response(null, { status: 503 }));
  await compared;

  assert.deepEqual(beforeFlipkartFinishes, ["source", "retailer"]);
  assert.deepEqual(events.map(event => event.type), ["source", "retailer", "error"]);
});

test("Firecrawl keeps empty and malformed web results distinct", async t => {
  const saved = process.env.FIRECRAWL_API_KEY;
  t.after(() => {
    if (saved === undefined) delete process.env.FIRECRAWL_API_KEY;
    else process.env.FIRECRAWL_API_KEY = saved;
  });
  process.env.FIRECRAWL_API_KEY = "test";
  const urls = [1, 2, 3, 4, 5].map(n => `https://shop.in/item-${n}`);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ success: true, data: { web: [] } }));
  fetch.mock.mockImplementationOnce(async () => Response.json({ success: true, data: { web: [{}, ...urls.map(url => ({ url }))] } }));
  const signal = AbortSignal.timeout(1000);

  assert.deepEqual(await search("Casio D011", signal), [null, ...urls.slice(0, 4)]);
  assert.deepEqual(await search("Casio D011", signal), []);
  fetch.mock.mockImplementationOnce(async () => Response.json({ success: true, data: {} }));
  await assert.rejects(search("Casio D011", signal));
});

test("a fallback page without an offer does not hide an exact listing with stock evidence", async t => {
  const keys = ["FIRECRAWL_API_KEY", "TINYFISH_API_KEY", "SPIDRA_API_KEY", "SARVAM_API_KEY", "DATABASE_URL"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  for (const key of keys) delete process.env[key];
  process.env.FIRECRAWL_API_KEY = "test";
  process.env.TINYFISH_API_KEY = "test";

  const amazon = "https://www.amazon.in/dp/B000GAYQJ0";
  const retailer = "https://shop.in/watches/casio-d011";
  const title = "Casio Vintage A-158WA-1Q Digital Watch D011";
  const details = `# ${title}\n\nA stainless steel wristwatch with an adjustable clasp, digital display, quartz movement, stopwatch, and manufacturer warranty with this purchase.`;
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const endpoint = new URL(input);
    const { query, url, urls } = JSON.parse(String(init?.body));
    if (endpoint.hostname === "api.fetch.tinyfish.ai") {
      const [requested] = urls;
      return Response.json({ results: [{ url: requested, title, text: details + (requested === amazon ? "\n\n₹1,895" : "\n\nIn stock") }] });
    }
    if (endpoint.pathname === "/v2/search") {
      return Response.json({ success: true, data: { web: query.startsWith("site:") ? [] : [{ url: retailer }] } });
    }
    return Response.json({ data: { metadata: { title, url }, markdown: details } });
  });

  const events: CompareEvent[] = [];
  await compare(amazon, AbortSignal.timeout(2500), event => events.push(event));
  const matches = events.filter(event => event.type === "retailer");
  assert.deepEqual(matches.map(({ result: { observation } }) => [observation.url, observation.offer.stock]), [[retailer, "in_stock"]]);
});

test("unsupported LLM search terms fall back to the product details", async t => {
  const saved = process.env.SARVAM_API_KEY;
  t.after(() => {
    if (saved === undefined) delete process.env.SARVAM_API_KEY;
    else process.env.SARVAM_API_KEY = saved;
  });
  process.env.SARVAM_API_KEY = "test";
  t.mock.method(globalThis, "fetch", async () => Response.json({ choices: [{ message: {
    content: JSON.stringify({ query: "site:flipkart.com Casio A168WA-1 D013" }),
  } }] }));
  const product = parseIdentity("Casio Vintage A-158WA-1Q Digital Watch D011", []);
  assert.equal(await productQuery(product, AbortSignal.timeout(1000)), "Casio A-158WA-1Q D011");
});

test("an empty Amazon colour field does not pick up the adjacent store link", () => {
  const product = parseIdentity("Casio Vintage A-158WA-1Q Digital Watch D011", ["Colour:", "Visit the Casio Store"]);
  assert.equal(product.colour, null);
});

test("the default Flipkart lookup can recover an exact Truke listing alongside the brand store", async t => {
  const keys = ["FIRECRAWL_API_KEY", "TINYFISH_API_KEY", "SPIDRA_API_KEY", "SARVAM_API_KEY", "DATABASE_URL"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  for (const key of keys) delete process.env[key];
  process.env.FIRECRAWL_API_KEY = "test";
  process.env.TINYFISH_API_KEY = "test";

  const amazon = "https://www.amazon.in/dp/B0FKBWTWZ8";
  const brandStore = "https://www.truke.in/product/647d01c0-e6bd-4fcd-a794-ba8a4bd6ed0d";
  const flipkart = "https://www.flipkart.com/truke-mega-7-earbuds/p/itm8a7f99dd0e073";
  const variant = flipkart + "?pid=ACCHEJT7UXZGYZJE";
  const featured = "https://1.www.flipkart.com/bn/truke-mega-7-earbuds/p/itm8a7f99dd0e073?pid=ACCHEJT7UXZGYZJE";
  const black = "https://www.flipkart.com/truke-mega-7-earbuds-black/p/itmb6b5973bad238";
  const title = "truke Mega 7 True Wireless Earbuds (Coffee Brown)";
  const details = "\n\nTrue wireless earbuds with spatial audio, dual pairing and 60 hours of playtime. Includes a charging case, cable, user guide and warranty information.";
  const queries: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const endpoint = new URL(input);
    const { query, url, urls } = JSON.parse(String(init?.body));
    if (endpoint.hostname === "api.fetch.tinyfish.ai") {
      if (urls[0] === amazon) return Response.json({ results: [{ url: amazon, title,
        text: "# " + title + "\n\n₹899\n\nBrand: truke\n\nColour: Coffee Brown" + details }] });
      return Response.json({ results: [] });
    }
    if (endpoint.pathname === "/v2/search") {
      queries.push(query);
      const hits = query === "truke Mega 7 Coffee Brown" ? [brandStore, flipkart]
        : query === "site:flipkart.com truke Mega 7 earbuds Coffee Brown" ? [featured, black] : [];
      return Response.json({ success: true, data: { web: hits.map(url => ({ url })) } });
    }
    if (url !== brandStore && url !== flipkart && url !== variant && url !== black) return new Response(null, { status: 404 });
    const name = url === brandStore ? "Buy Mega 7 Earbuds | Truke India" : "truke Mega 7 Gaming TWS Earbuds";
    const colour = url === black ? "Coal Black" : "Coffee brown";
    return Response.json({ data: { metadata: { url, title: name },
      markdown: "# " + name + "\n\n₹899\n\nSelected Color:\n\n" + colour + "\n\nColor: Brown" + details } });
  });
  const events: CompareEvent[] = [];
  await compare(amazon, AbortSignal.timeout(2500), event => events.push(event));
  assert.deepEqual(queries, ["truke Mega 7 Coffee Brown", "site:flipkart.com truke Mega 7 earbuds Coffee Brown"]);
  const matches = events.filter(event => event.type === "retailer").map(event => event.result.observation.url.split("?")[0]);
  assert.deepEqual(matches.sort(), [brandStore, flipkart].sort());
});

test("similar listings from the web and Flipkart are a fallback for an empty exact comparison", async t => {
  const keys = ["FIRECRAWL_API_KEY", "TINYFISH_API_KEY", "SPIDRA_API_KEY", "SARVAM_API_KEY", "DATABASE_URL"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  for (const key of keys) delete process.env[key];
  process.env.FIRECRAWL_API_KEY = "test";

  const amazon = "https://www.amazon.in/dp/B0FKBWTWZ8";
  const black = "https://www.flipkart.com/truke-mega-7-earbuds-black/p/itmb6b5973bad238";
  const brown = "https://www.flipkart.com/truke-mega-7-earbuds-brown/p/itm8a7f99dd0e073";
  const webStore = "https://shop.in/earbuds/truke-mega-8";
  const accessory = "https://shop.in/earbuds/truke-mega-7-case";
  const noOffer = "https://shop.in/earbuds/truke-mega-9";
  const titles: Record<string, [string, string]> = {
    [amazon]: ["truke Mega 7 True Wireless Earbuds", "Coffee Brown"],
    [brown]: ["truke Mega 7 True Wireless Earbuds", "Coffee Brown"],
    [black]: ["truke Mega 7 True Wireless Earbuds", "Coal Black"],
    [webStore]: ["truke Mega 8 True Wireless Earbuds", "Black"],
    [accessory]: ["truke Silicone Case for Mega 7 Earbuds", "Coal Black"],
    [noOffer]: ["truke Mega 9 True Wireless Earbuds", "Red"],
  };
  const queries: string[] = [];
  let includeExact = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(input);
    const { query, url } = JSON.parse(String(init?.body));
    if (pathname === "/v2/search") {
      queries.push(query);
      const hits = query.startsWith("site:flipkart.com ")
        ? [black + "?pid=ACCMEGA7BLACK", ...(includeExact ? [brown] : [])]
        : [webStore, accessory, noOffer, black];
      return Response.json({ success: true, data: { web: hits.map(url => ({ url })) } });
    }
    const [title, colour] = titles[url.split("?")[0]];
    const offer = url === noOffer ? "" : "\n\n₹899\n\nIn stock";
    return Response.json({ data: { metadata: { title, url },
      markdown: `# ${title}\n\nBrand: truke\n\nColour: ${colour}${offer}\n\nTrue wireless earbuds with spatial audio, dual pairing and 60 hours of playtime. Includes a charging cable, user guide and warranty information.` } });
  });

  const events: CompareEvent[] = [];
  await compare(amazon, AbortSignal.timeout(2500), event => events.push(event));
  assert.deepEqual(events.map(event => event.type), ["source", "similar"]);
  const suggestions = events.find(event => event.type === "similar")?.results;
  assert.deepEqual(suggestions?.map(result => [result.retailer.host, result.observation.url.split("?")[0], result.reason]), [
    ["shop.in", webStore, "Different model · Mega 8"],
    ["flipkart.com", black, "Different colour · Coal Black"],
  ]);

  events.length = 0;
  includeExact = true;
  await compare(amazon, AbortSignal.timeout(2500), event => events.push(event));
  assert.deepEqual(events.map(event => event.type), ["source", "retailer"]);
  assert.equal(events.find(event => event.type === "retailer")?.result.observation.url, brown);
  assert.deepEqual(queries, [
    "truke Mega 7 Coffee Brown", "site:flipkart.com truke Mega 7 earbuds Coffee Brown",
    "truke Mega 7 Coffee Brown", "site:flipkart.com truke Mega 7 earbuds Coffee Brown",
  ]);
});
