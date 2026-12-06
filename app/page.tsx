"use client";

import { useRef, useState, type FormEvent } from "react";
import {
  AMAZON_LINK_ERROR, amazonShortUrl, amazonUrl, CATEGORY_NAME, PLATFORM_NAME, PLATFORMS,
  type CompareEvent, type Platform, type PlatformResult, type Source,
} from "../lib/domain.ts";

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const LABEL = { in_stock: "In stock", out_of_stock: "Out of stock", not_listed: "Not listed", couldnt_check: "Couldn’t check" };
const MARK = { in_stock: "●", out_of_stock: "●", not_listed: "○", couldnt_check: "!" };

function SourceCard({ source }: { source: Source }) {
  const { identity } = source;
  const storage = identity.storageGb && (identity.storageGb >= 1024 ? identity.storageGb / 1024 + " TB" : identity.storageGb + " GB");
  const facts = [identity.category && CATEGORY_NAME[identity.category], identity.brand, identity.model,
    identity.ramGb && identity.ramGb + " GB RAM", storage, identity.screenInches && identity.screenInches + " inch",
    identity.colour, identity.gender].filter(Boolean);
  return (
    <section className="card source-card" aria-labelledby="source-name">
      <div>
        <p className="store-label">Amazon India</p>
        <h2 id="source-name">{identity.title}</h2>
        {facts.length > 0 && <p className="facts">{facts.join(" · ")}</p>}
        {source.note && <p className="detail">{source.note}</p>}
        <a href={source.url} target="_blank" rel="noreferrer">Open Amazon listing <span aria-hidden="true">↗</span></a>
      </div>
    </section>
  );
}

function PlatformCard({ platform, result, onRetry }: { platform: Platform; result?: PlatformResult; onRetry(): void }) {
  const name = PLATFORM_NAME[platform];
  if (!result) {
    return (
      <article className="card retailer-card" aria-busy="true">
        <div className="retailer-head"><h3>{name}</h3><span className="status">Checking…</span></div>
        <p className="detail">Searching {name} and checking each listing.</p>
      </article>
    );
  }
  return (
    <article className={"card retailer-card result-" + result.state}>
      <div className="retailer-head">
        <h3>{name}</h3>
        <span className={"status " + result.state}><span aria-hidden="true">{MARK[result.state]} </span>{LABEL[result.state]}</span>
      </div>
      {(result.state === "in_stock" || result.state === "out_of_stock") && (
        <>
          <p className="detail">{result.title}</p>
          {result.price !== undefined && <p className="price">{money.format(result.price)}</p>}
          <div className="card-footer">
            <a href={result.url} target="_blank" rel="noreferrer">Open on {name} <span aria-hidden="true">↗</span></a>
          </div>
        </>
      )}
      {result.state === "not_listed" && <p className="detail">{name} doesn’t sell this product.</p>}
      {result.state === "couldnt_check" && (
        <>
          <p className="detail">{result.reason}</p>
          <button type="button" className="retry" onClick={onRetry}>Retry</button>
        </>
      )}
    </article>
  );
}

async function readComparison(url: string, signal: AbortSignal, emit: (event: CompareEvent) => void) {
  const response = await fetch("/api/compare", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }), signal,
  });
  if (!response.ok) {
    const payload: { error?: string } = await response.json().catch(() => ({}));
    throw new Error(payload.error ?? "The comparison service is unavailable.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The comparison did not start.");
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (signal.aborted) return;
    if (done) throw new Error("The comparison was interrupted. Try again.");
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line) continue;
      const event: CompareEvent = JSON.parse(line);
      if (event.type === "done") return;
      emit(event);
    }
  }
}

export default function Home() {
  const [input, setInput] = useState("");
  const [link, setLink] = useState("");
  const [source, setSource] = useState<Source>();
  const [results, setResults] = useState<Partial<Record<Platform, PlatformResult>>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);

  async function run(url: string) {
    request.current?.abort();
    const active = new AbortController();
    request.current = active;
    setLink(url);
    setError("");
    setLoading(true);
    setSource(undefined);
    setResults({});
    try {
      await readComparison(url, active.signal, event => {
        if (event.type === "source") setSource(event.source);
        if (event.type === "platform") setResults(previous => ({ ...previous, [event.platform]: event.result }));
        if (event.type === "error") setError(event.message);
      });
    } catch (failure) {
      if (!active.signal.aborted) setError(failure instanceof Error ? failure.message : "Comparison failed. Try again.");
    } finally {
      if (request.current === active) setLoading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const url = amazonUrl(input) ?? amazonShortUrl(input);
    if (!url) {
      setSource(undefined); // don't leave an earlier link's results under the error
      setResults({});
      return setError(AMAZON_LINK_ERROR);
    }
    void run(url);
  }

  const platforms = source?.identity.category ? PLATFORMS[source.identity.category] : [];
  return (
    <main className="shell">
      <header className="brand-bar"><span className="wordmark">Retail Match</span></header>
      <section className="intro">
        <h1>Find the same product.</h1>
        <p>Paste an Amazon India link for a smartphone, TV, pair of sneakers, or T-shirt, polo or jersey. We check Flipkart, Croma and Myntra for the exact same product.</p>
        <form onSubmit={submit}>
          <label htmlFor="product-url">Amazon India product link</label>
          <div className="url-row">
            <input id="product-url" type="text" inputMode="url" name="url" autoComplete="off" placeholder="https://www.amazon.in/dp/…" required
              maxLength={2500} value={input} onChange={event => setInput(event.target.value)} />
            <button type="submit" disabled={loading}>Compare <span aria-hidden="true">→</span></button>
          </div>
        </form>
      </section>
      {loading && !source && <p className="feedback" role="status">Reading the Amazon listing…</p>}
      {error && <p className="feedback error" role="alert">{error}</p>}
      {source && (
        <div className="results" aria-live="polite">
          <SourceCard source={source} />
          {platforms.length > 0 && (
            <section aria-labelledby="comparison-title">
              <h2 className="section-heading" id="comparison-title">On other platforms</h2>
              <div className="cards">
                {platforms.map(platform => (
                  <PlatformCard key={platform} platform={platform} result={results[platform] ?? (loading ? undefined : { state: "couldnt_check", reason: "The check didn’t finish." })}
                    onRetry={() => void run(link)} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </main>
  );
}
