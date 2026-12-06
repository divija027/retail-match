import { env } from "cloudflare:workers";
import { after } from "next/server";
import { z } from "zod";
import { kvCache, memoryCache, type KV } from "../../../lib/cache.ts";
import { compare } from "../../../lib/compare.ts";
import { AMAZON_LINK_ERROR, amazonShortUrl, amazonUrl, DEADLINE_MS, type CompareEvent } from "../../../lib/domain.ts";
import { resolveAmazonLink, within } from "../../../lib/providers.ts";
import { createTrace } from "../../../lib/telemetry.ts";

const body = z.strictObject({ url: z.string().max(2500) });
const bindings = env as unknown as { COMPARE_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> }; CACHE?: KV };
const localCache = memoryCache(); // `vite dev` without a KV binding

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
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "Submit from the comparison page." }, { status: 403 });
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return Response.json({ error: "Send the link as JSON." }, { status: 415 });
  const input = body.safeParse(await readBody(request).catch(() => null));
  if (!input.success) return Response.json({ error: AMAZON_LINK_ERROR }, { status: 400 });
  const direct = amazonUrl(input.data.url);
  const short = direct ? null : amazonShortUrl(input.data.url);
  if (!direct && !short) return Response.json({ error: AMAZON_LINK_ERROR }, { status: 400 });
  const client = request.headers.get("cf-connecting-ip");
  if (bindings.COMPARE_LIMIT && client && !(await bindings.COMPARE_LIMIT.limit({ key: client })).success) {
    return Response.json({ error: "Too many comparisons. Wait a minute and try again." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const url = direct ?? (short && await resolveAmazonLink(short, within(request.signal, 3000)).catch(() => null));
  if (!url) return Response.json({ error: "Couldn’t open the share link. Paste the full Amazon India product link." }, { status: 400 });

  const trace = createTrace();
  const cache = bindings.CACHE ? kvCache(bindings.CACHE) : localCache;
  const abort = new AbortController();
  const signal = AbortSignal.any([request.signal, abort.signal]);
  const finished = Promise.withResolvers<void>();
  after(finished.promise.then(() => trace.flush()));
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const emit = (event: CompareEvent) => {
        if (!closed) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      const finish = () => {
        if (closed) return;
        emit({ type: "done" });
        closed = true;
        clearTimeout(timer);
        controller.close();
        finished.resolve();
      };
      // compare() has its own deadline and emits a result for every platform; this is the backstop.
      const timer = setTimeout(() => {
        emit({ type: "error", message: "The comparison timed out. Try again." });
        finish();
        abort.abort();
      }, DEADLINE_MS + 5000);
      signal.addEventListener("abort", finish, { once: true });
      void compare(url, AbortSignal.any([signal, AbortSignal.timeout(DEADLINE_MS)]), emit, { cache, trace })
        .catch(() => emit({ type: "error", message: "Couldn’t complete the comparison. Try again." }))
        .finally(finish);
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform" } });
}
