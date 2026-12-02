"use client";

import { useRef, useState, type FormEvent } from "react";
import { AMAZON_LINK_ERROR, amazonShortUrl, amazonUrl, PIN, type CompareEvent, type Observation, type Offer, type Result, type Retailer } from "../lib/domain.ts";

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const timestamp = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const statuses = {
  in_stock: "In stock",
  out_of_stock: "Out of stock",
  not_listed: "Not listed",
  not_deliverable: "Doesn’t deliver here",
  unverified: "Couldn’t verify",
};

function Price({ observation }: { observation: Observation }) {
  const { offer } = observation;
  if (offer.price === null) return <p className="price-unavailable">Price unavailable</p>;
  return (
    <div>
      <p className="price">{money.format(offer.price / 100)}</p>
      {offer.fee !== null && offer.fee > 0 && <p className="detail">+ {money.format(offer.fee / 100)} listed fee</p>}
    </div>
  );
}

function verifiedTotal(offer: Offer | undefined) {
  if (!offer || offer.stock !== "in_stock" || offer.delivery !== "deliverable") return null;
  return offer.price !== null && offer.fee !== null ? offer.price + offer.fee : null;
}

function Card({ retailer, result, pending, source, onRetry }: {
  retailer: Retailer; result?: Result; pending: boolean; source: Observation; onRetry?: () => void;
}) {
  const observed = result?.observation;
  const amazonTotal = verifiedTotal(source.offer);
  const retailerTotal = result?.status === "in_stock" ? verifiedTotal(observed?.offer) : null;
  const delta = amazonTotal !== null && retailerTotal !== null ? retailerTotal - amazonTotal : null;
  return (
    <article className="card retailer-card" aria-busy={pending}>
      <div className="retailer-head">
        <h3>{retailer.name}</h3>
        {pending ? <span className="status checking">Checking</span>
          : result && <span className={"status " + result.status}>{statuses[result.status]}</span>}
      </div>
      {observed && <Price observation={observed} />}
      {delta !== null && <p className="detail">{delta === 0 ? "Same total as Amazon"
        : money.format(Math.abs(delta) / 100) + (delta < 0 ? " less than Amazon" : " more than Amazon")}</p>}
      {result?.reason && <p className="detail">{result.reason}</p>}
      {observed && (
        <div className="card-footer">
          <a href={observed.url} target="_blank" rel="noreferrer">Open product <span aria-hidden="true">↗</span></a>
          <span className="detail">{timestamp.format(new Date(observed.offer.checkedAt))} IST</span>
        </div>
      )}
      {result?.status === "unverified" && onRetry && (
        <button className="retry" type="button" onClick={onRetry} disabled={pending}>Retry {retailer.name}</button>
      )}
    </article>
  );
}

export default function Home() {
  const [input, setInput] = useState("");
  const [source, setSource] = useState<Observation>();
  const [retailers, setRetailers] = useState<Retailer[]>([]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [pendingTarget, setPendingTarget] = useState<string>();
  const loading = pendingTarget === "all";
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const lastUrl = useRef("");

  async function run(url: string, retailer?: string) {
    request.current?.abort();
    const active = new AbortController();
    request.current = active;
    setError("");
    setPendingTarget(retailer ?? "all");
    if (!retailer) {
      lastUrl.current = url;
      setSource(undefined);
      setRetailers([]);
      setResults({});
    }
    try {
      const response = await fetch("/api/compare", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, retailer }), signal: active.signal,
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
        if (done || active.signal.aborted) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line) continue;
          const event: CompareEvent = JSON.parse(line);
          if (event.type === "source") {
            lastUrl.current = event.observation.url;
            setSource(event.observation);
            setRetailers(event.retailers);
          }
          if (event.type === "retailer") {
            const { result } = event;
            setResults(previous => ({ ...previous, [result.retailer.host]: result }));
          }
          if (event.type === "error") setError(event.message);
        }
      }
    } catch (failure) {
      if (!active.signal.aborted) setError(failure instanceof Error ? failure.message : "Comparison failed. Try again.");
    } finally {
      if (request.current === active) {
        setPendingTarget(undefined);
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const url = amazonUrl(input) ?? amazonShortUrl(input);
    if (!url) {
      setError(AMAZON_LINK_ERROR);
      return;
    }
    void run(url);
  }

  const extras = Object.values(results).filter(result => result.extra);
  const facts = source ? [source.identity.model, source.identity.screen ? source.identity.screen + " inch" : null,
    source.identity.ram ? source.identity.ram + " GB RAM" : null, source.identity.storage ? source.identity.storage + " GB storage" : null,
    source.identity.colour, source.identity.size ? "Size " + source.identity.size : null].filter(Boolean) : [];
  return (
    <main className="shell">
      <header className="brand-bar">
        <span className="wordmark">Retail Match</span>
        <span className="pin">Mumbai <strong>{PIN}</strong></span>
      </header>
      <section className="intro">
        <h1>Find the same product.</h1>
        <p>Compare products from Amazon India with other Indian stores.</p>
        <form onSubmit={submit}>
          <label htmlFor="product-url">Amazon India product link</label>
          <div className="url-row">
            <input id="product-url" type="text" inputMode="url" name="url" autoComplete="off" placeholder="https://www.amazon.in/dp/…" required
              maxLength={2500} value={input} onChange={event => setInput(event.target.value)} />
            <button type="submit">Compare <span aria-hidden="true">→</span></button>
          </div>
        </form>
      </section>
      {loading && !source && <p className="feedback" role="status">Reading the Amazon listing…</p>}
      {error && <p className="feedback error" role="alert">{error}</p>}
      {source && (
        <div className="results" aria-live="polite">
          <section className="card source-card" aria-labelledby="source-name">
            <div>
              <p className="store-label">Amazon India</p>
              <h2 id="source-name">{source.identity.name}</h2>
              {facts.length > 0 && <p className="facts">{facts.join(" · ")}</p>}
              {source.evidence === "search_index" && <p className="detail">Product found in search. Live Amazon price and stock couldn’t be verified.</p>}
              <a href={source.url} target="_blank" rel="noreferrer">Open Amazon listing <span aria-hidden="true">↗</span></a>
            </div>
            <Price observation={source} />
          </section>
          <section aria-labelledby="comparison-title">
            <h2 className="section-heading" id="comparison-title">Compare stores</h2>
            <div className="cards">
              {retailers.map(retailer => (
                <Card key={retailer.host} retailer={retailer} result={results[retailer.host]}
                  source={source} pending={(loading && !results[retailer.host]) || pendingTarget === retailer.host}
                  onRetry={!pendingTarget ? () => void run(lastUrl.current, retailer.host) : undefined} />
              ))}
            </div>
          </section>
          {extras.length > 0 && (
            <section aria-labelledby="other-title">
              <h2 className="section-heading" id="other-title">Other retailers</h2>
              <div className="cards">{extras.map(result => (
                <Card key={result.retailer.host} retailer={result.retailer} result={result} source={source} pending={false} />
              ))}</div>
            </section>
          )}
        </div>
      )}
    </main>
  );
}
