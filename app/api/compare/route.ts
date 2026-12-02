import { env } from "cloudflare:workers";
import { z } from "zod";
import { compare } from "../../../lib/compare.ts";
import { AMAZON_LINK_ERROR, AMAZON_READ_MS, amazonShortUrl, amazonUrl, CROMA, DEADLINE_MS, FLIPKART, MYNTRA, PIN, PIN_FORMAT, type CompareEvent, type Retailer } from "../../../lib/domain.ts";
import { resolveAmazonLink, within } from "../../../lib/providers.ts";

const body = z.strictObject({ url: z.string().max(2500), retailer: z.enum([FLIPKART.host, CROMA.host, MYNTRA.host]).optional(),
  pin: z.string().max(32).optional() });
const bindings = env as unknown as { COMPARE_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> } };

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  let count = 0;
  let value = "";
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(value + decoder.decode()) as unknown;
      count += chunk.value.byteLength;
      if (count > 4096) return null;
      value += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function POST(request: Request) {
  const end = Date.now() + DEADLINE_MS + (process.env.SPIDRA_API_KEY ? AMAZON_READ_MS : 0);
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "Submit from the comparison page." }, { status: 403 });
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return Response.json({ error: "Send the link as JSON." }, { status: 415 });
  const input = body.safeParse(await readBody(request).catch(() => null));
  if (!input.success) return Response.json({ error: AMAZON_LINK_ERROR }, { status: 400 });
  const pin = input.data.pin?.trim() || PIN;
  if (!PIN_FORMAT.test(pin)) return Response.json({ error: "Enter a valid 6-digit Indian PIN." }, { status: 400 });
  const direct = amazonUrl(input.data.url);
  const short = direct ? null : amazonShortUrl(input.data.url);
  if (!direct && !short) return Response.json({ error: AMAZON_LINK_ERROR }, { status: 400 });
  const client = request.headers.get("cf-connecting-ip");
  if (bindings.COMPARE_LIMIT && client && !(await bindings.COMPARE_LIMIT.limit({ key: client })).success) {
    return Response.json({ error: "Too many comparisons. Wait a minute and try again." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const url = direct ?? (short && await resolveAmazonLink(short, within(request.signal, 1800)).catch(() => null));
  if (!url) return Response.json({ error: "Couldn’t open the share link. Paste the full Amazon India product link." }, { status: 400 });
  if ((!process.env.TINYFISH_API_KEY && !process.env.TAVILY_API_KEY)
    || (!process.env.TINYFISH_API_KEY && !process.env.FIRECRAWL_API_KEY)) {
    return Response.json({ error: "The comparison service needs its search and fetch credentials." }, { status: 503 });
  }
  const abort = new AbortController();
  const signal = AbortSignal.any([request.signal, abort.signal]);
  const encoder = new TextEncoder();
  const requested = input.data.retailer;
  let finish: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let retailers: Retailer[] = [];
      const completed = new Set<string>();
      const emit = (event: CompareEvent) => {
        if (closed) return;
        if (event.type === "source") {
          retailers = event.retailers;
          if (event.resetRetailers) completed.clear();
        }
        if (event.type === "retailer") completed.add(event.result.retailer.host);
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      finish = () => {
        if (closed) return;
        emit({ type: "done" });
        closed = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        controller.close();
      };
      const timer = setTimeout(() => {
        if (retailers.length === 0) emit({ type: "error", message: "The Amazon product check timed out. Try again." });
        for (const retailer of retailers) {
          if ((!requested || requested === retailer.host) && !completed.has(retailer.host)) {
            emit({ type: "retailer", result: { retailer, status: "unverified", reason: "The retailer check timed out. Try again." } });
          }
        }
        finish();
        abort.abort();
      }, Math.max(0, end - Date.now()));
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) {
        finish();
        return;
      }
      void compare(url, requested, signal, end, emit, pin).catch(() => {
        emit({ type: "error", message: "Couldn’t complete the comparison. Try again." });
      }).finally(finish);
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(stream, { headers: {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
  } });
}
