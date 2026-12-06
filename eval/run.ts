// The reviewers' 20 links, scored the way they scored them.
//   pnpm eval                 runs the pipeline in this process (keys from .dev.vars)
//   pnpm eval --base <url>    calls a running app: local dev, a preview version or production
//   pnpm eval --only tv,vivo  runs the cases whose category or name matches
//   pnpm eval --verbose       also prints each platform's searches, checked listings and LLM answers (in-process only)
import { memoryCache } from "../lib/cache.ts";
import { compare } from "../lib/compare.ts";
import { productId, type CompareEvent, type Platform, type PlatformResult } from "../lib/domain.ts";
import { noTrace, type Trace } from "../lib/telemetry.ts";
import golden from "./golden.json" with { type: "json" };

type Expected = { state: string; ids?: string[]; pids?: string[]; reject?: string[]; today?: string; why?: string; unstable?: string };
type Case = { name: string; category: string; amazon: string } & Partial<Record<Platform, Expected>>;

const flag = (name: string) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const base = flag("--base")?.replace(/\/$/, "");
const only = flag("--only");
const verbose = process.argv.includes("--verbose");
const calls = new Map<string, { n: number; failed: number }>();
if (verbose && !base) {
  // Tally requests per provider host: Firecrawl's plan allows 10 searches and 10 scrapes a minute.
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const target = url.pathname === "/v2/scrape" && typeof init?.body === "string" ? " " + new URL(JSON.parse(init.body).url).hostname.split(".").at(-2) : "";
    const host = (url.hostname.startsWith("api.") ? url.hostname + url.pathname.replace(/\/[^/]*\d[^/]*$/, "") : url.hostname) + target;
    const tally = calls.get(host) ?? { n: 0, failed: 0 };
    calls.set(host, { ...tally, n: tally.n + 1 });
    const response = await real(input, init).catch(error => { calls.get(host)!.failed++; throw error; });
    if (!response.ok) calls.get(host)!.failed++;
    return response;
  };
}
const cache = memoryCache();

type Checked = { platform: string; searches: string[]; candidates: number; picked: string | null;
  checks: { id: string; title: string; unreadable?: boolean; state?: string; colour?: string; family?: string; codes?: string[]; verdict?: string }[] };
const describe = (p: Checked) => [`   [${p.platform}] ${p.candidates} candidates · ${p.searches.join(" · ")}`,
  ...p.checks.map(c => `     ${c.id} ${c.unreadable ? "UNREADABLE" : c.state} “${c.title}” ${c.colour ?? "-"}/${c.family ?? "-"} [${(c.codes ?? []).join(", ")}] → ${c.verdict ?? ""}`),
  `     picked ${p.picked}`].join("\n");

async function run(amazon: string, log: string[]): Promise<CompareEvent[]> {
  const events: CompareEvent[] = [];
  if (!base) {
    const trace: Trace = !verbose ? noTrace : { ...noTrace,
      generation: g => log.push(`   llm ${g.task} ${g.model} ${g.status}: ${g.output}`),
      capture: (event, p) => event === "platform_checked" && log.push(describe(p as Checked)) };
    await compare(amazon, AbortSignal.timeout(50_000), event => {
      events.push(event);
      if (verbose && event.type === "source") log.push("   source " + JSON.stringify({ ...event.source.identity, details: undefined }) + (event.source.note ? " NOTE " + event.source.note : ""));
    }, { cache, trace });
    return events;
  }
  const response = await fetch(base + "/api/compare", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ url: amazon }) });
  if (!response.ok) return [{ type: "error", message: "HTTP " + response.status + " " + await response.text() }];
  for (const line of (await response.text()).split("\n")) if (line) events.push(JSON.parse(line));
  return events;
}

function score(platform: Platform, expected: Expected, got: PlatformResult | undefined) {
  const want = expected.today ?? expected.state;
  if (!got) return { listing: false, stock: false, note: "no result" };
  if (want === "not_listed" || want === "couldnt_check") return { listing: got.state === want, stock: true, note: expected.why ?? "" };
  if (got.state !== "in_stock" && got.state !== "out_of_stock") return { listing: false, stock: false, note: got.state === "couldnt_check" ? got.reason : "" };
  const [id, pid] = (productId(platform, got.url) ?? "").split(":");
  const listing = !!expected.ids?.includes(id) || !!(pid && expected.pids?.includes(pid));
  const stock = want === "listed" || want === got.state;
  return { listing, stock, note: [expected.why, !listing && "got " + got.url, !stock && "stock " + got.state].filter(Boolean).join("; ") };
}

const cases = (golden.cases as Case[]).filter(c => !only || only.split(",").some(o => c.category === o || c.name.toLowerCase().includes(o.toLowerCase())));
const rows: { name: string; category: string; ok: boolean; lines: string[] }[] = [];
const started = Date.now();
for (let i = 0; i < cases.length; i += 4) {
  rows.push(...await Promise.all(cases.slice(i, i + 4).map(async c => {
    const t0 = Date.now();
    const log: string[] = [];
    const events = await run(c.amazon, log);
    const results = Object.fromEntries(events.flatMap(e => e.type === "platform" ? [[e.platform, e.result]] : [])) as Partial<Record<Platform, PlatformResult>>;
    const errors = events.flatMap(e => e.type === "error" ? [e.message] : []);
    let ok = true;
    const lines = (["flipkart", "croma", "myntra"] as Platform[]).filter(p => c[p]).map(p => {
      const s = score(p, c[p]!, results[p]);
      ok &&= s.listing && s.stock;
      const want = c[p]!.today ? `${c[p]!.state}→${c[p]!.today}` : c[p]!.state;
      return `   ${s.listing && s.stock ? "✓" : "✗"} ${p.padEnd(8)} want ${want.padEnd(24)} got ${(results[p]?.state ?? "—").padEnd(13)} ${s.note}`;
    });
    return { name: c.name, category: c.category, ok, lines: [`${ok ? "✓" : "✗"} ${c.name}  (${((Date.now() - t0) / 1000).toFixed(1)}s)${errors.length ? "  error: " + errors.join(" | ") : ""}`, ...lines, ...log] };
  })));
}
for (const row of rows) console.log(row.lines.join("\n"));
const by = (category: string) => rows.filter(r => r.category === category);
console.log(`\n${rows.filter(r => r.ok).length}/${rows.length} fully right · ` + ["phone", "tv", "sneakers", "apparel"]
  .map(k => `${k} ${by(k).filter(r => r.ok).length}/${by(k).length}`).join(" · ") + ` · ${((Date.now() - started) / 1000).toFixed(0)}s`);
if (calls.size) console.log([...calls].sort((a, b) => b[1].n - a[1].n).map(([host, t]) => `${host} ${t.n}${t.failed ? ` (${t.failed} failed)` : ""}`).join(" · "));
process.exitCode = rows.every(r => r.ok) ? 0 : 1;
