import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../lib/compare.ts";
import type { CompareEvent } from "../lib/domain.ts";
import { productQuery } from "../lib/models.ts";
import { parseIdentity } from "../lib/parse.ts";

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
