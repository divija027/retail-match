"use client";

import { useRef, useState, type FormEvent } from "react";
import { AMAZON_LINK_ERROR, amazonShortUrl, amazonUrl, PIN, PIN_FORMAT, type CompareEvent, type Observation, type Offer, type Result, type Retailer } from "../lib/domain.ts";

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const timestamp = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const statuses = {
  in_stock: "In stock",
  out_of_stock: "Out of stock",
  not_listed: "No exact match found",
  not_deliverable: "Doesn’t deliver here",
  unverified: "Couldn’t verify",
};

function Price({ observation }: { observation: Observation }) {
  const { offer } = observation;
  if (offer.price === null) return (
    <div>
      <p className="price-unavailable">{offer.pagePrice !== undefined ? "Live price unavailable" : offer.mrp !== undefined ? "Selling price unavailable" : "Price unavailable"}</p>
      {offer.pagePrice !== undefined && <p className="detail">Page price {money.format(offer.pagePrice / 100)}</p>}
      {offer.mrp !== undefined && <p className="detail">MRP {money.format(offer.mrp / 100)}</p>}
    </div>
  );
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

function AmazonCard({ source, loading }: { source: Observation; loading: boolean }) {
  const { model, watchCode, screen, ram, storage, colour, size } = source.identity;
  const facts = [model, watchCode, screen && screen + " inch", ram && ram + " GB RAM", storage && storage + " GB storage",
    colour, size && "Size " + size].filter(Boolean);
  const { stock, delivery } = source.offer;
  const deliveryText = {
    deliverable: "Delivers to this PIN",
    restricted: "Doesn’t deliver to this PIN",
    unknown: "Delivery to this PIN unverified",
  }[delivery];
  const availability = [stock === "unknown" ? null : statuses[stock], deliveryText].filter(Boolean).join(" · ");
  return (
    <section className="card source-card" aria-labelledby="source-name">
      <div>
        <p className="store-label">Amazon India</p>
        <h2 id="source-name">{source.identity.name}</h2>
        {facts.length > 0 && <p className="facts">{facts.join(" · ")}</p>}
        <p className="detail">{source.evidence !== "search_index" ? availability : loading
          ? "Product found in search. Checking Amazon price and stock…"
          : "Product found in search. Live Amazon price and stock couldn’t be verified."}</p>
        <a href={source.url} target="_blank" rel="noreferrer">Open Amazon listing <span aria-hidden="true">↗</span></a>
      </div>
      <Price observation={source} />
    </section>
  );
}

function RetailerEvidence({ result }: { result: Result }) {
  const { observation, listing, similar } = result;
  return (
    <>
      {observation && (
        <div className="card-footer">
          <a href={observation.url} target="_blank" rel="noreferrer">Open product <span aria-hidden="true">↗</span></a>
          <span className="detail">{timestamp.format(new Date(observation.offer.checkedAt))} IST</span>
        </div>
      )}
      {listing && !observation && (
        <div className="card-footer">
          <a href={listing.url} target="_blank" rel="noreferrer">Open retailer listing <span aria-hidden="true">↗</span></a>
          {listing.price !== undefined && <span className="detail">Listed at {money.format(listing.price / 100)}</span>}
        </div>
      )}
      {!!similar?.length && (
        <div className="similar">
          <h4>Similar products on Flipkart</h4>
          <ul>{similar.map(item => (
            <li key={item.url}><a href={item.url} target="_blank" rel="noreferrer">{item.title} <span aria-hidden="true">↗</span></a></li>
          ))}</ul>
        </div>
      )}
    </>
  );
}

function RetailerStatus({ result, pending }: { result?: Result; pending: boolean }) {
  if (pending) return <span className="status checking">Checking</span>;
  if (!result) return null;
  return <span className={"status " + result.status}>{result.listing ? "Model listed" : statuses[result.status]}</span>;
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
        <RetailerStatus result={result} pending={pending} />
      </div>
      {observed && <Price observation={observed} />}
      {delta !== null && <p className="detail">{delta === 0 ? "Same total as Amazon"
        : money.format(Math.abs(delta) / 100) + (delta < 0 ? " less than Amazon" : " more than Amazon")}</p>}
      {result?.reason && <p className="detail">{result.reason}</p>}
      {result && <RetailerEvidence result={result} />}
      {result?.status === "unverified" && onRetry && (
        <button className="retry" type="button" onClick={onRetry} disabled={pending}>Retry {retailer.name}</button>
      )}
    </article>
  );
}

function DeliveryLocation({ pin, onChange }: { pin: string; onChange(value: string): void }) {
  const [locating, setLocating] = useState(false);
  const [locationMessage, setLocationMessage] = useState("");
  const locationRequest = useRef(0);

  async function detectLocation() {
    const attempt = ++locationRequest.current;
    setLocating(true);
    setLocationMessage("");
    try {
      if (!navigator.geolocation) throw new Error("Location unavailable");
      const { coords } = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, { maximumAge: 60_000, timeout: 7000 }));
      if (attempt !== locationRequest.current) return;
      const endpoint = new URL("https://api.bigdatacloud.net/data/reverse-geocode-client");
      endpoint.search = new URLSearchParams({
        latitude: coords.latitude.toFixed(4), longitude: coords.longitude.toFixed(4), localityLanguage: "en",
      }).toString();
      const response = await fetch(endpoint, { referrerPolicy: "no-referrer", signal: AbortSignal.timeout(4500) });
      if (!response.ok) throw new Error("PIN lookup failed");
      const result: { countryCode?: string; postcode?: string } = await response.json();
      if (result.countryCode !== "IN" || typeof result.postcode !== "string" || !PIN_FORMAT.test(result.postcode.trim())) {
        throw new Error("No Indian PIN found");
      }
      if (attempt === locationRequest.current) {
        onChange(result.postcode.trim());
        setLocationMessage("Confirm the detected PIN before comparing.");
      }
    } catch {
      if (attempt === locationRequest.current) setLocationMessage("Location unavailable. Enter a PIN or leave it blank for Mumbai.");
    } finally {
      if (attempt === locationRequest.current) setLocating(false);
    }
  }

  function enterPin(event: React.ChangeEvent<HTMLInputElement>) {
    locationRequest.current++;
    setLocating(false);
    setLocationMessage("");
    onChange(event.target.value);
  }

  return (
    <div className="location-field">
      <label htmlFor="delivery-pin">Delivery PIN <span className="detail">(optional)</span></label>
      <div className="location-row">
        <input id="delivery-pin" name="pin" type="text" inputMode="numeric" autoComplete="postal-code"
          placeholder={PIN} maxLength={6} value={pin} aria-describedby="pin-hint" onChange={enterPin} />
        <button type="button" className="retry" disabled={locating} onClick={() => void detectLocation()}>
          {locating ? "Finding PIN…" : "Use my location"}
        </button>
      </div>
      <p className="detail" id="pin-hint" role="status">
        {locationMessage || "Defaults to Mumbai 400001. Location lookup shares approximate coordinates with BigDataCloud."}
      </p>
    </div>
  );
}

async function readComparison(url: string, pin: string, retailer: string | undefined, signal: AbortSignal, emit: (event: CompareEvent) => void) {
  const response = await fetch("/api/compare", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, pin, retailer }), signal,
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
    if (done || signal.aborted) return;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line) emit(JSON.parse(line));
    }
  }
}

export default function Home() {
  const [input, setInput] = useState("");
  const [pin, setPin] = useState("");
  const [checkedPin, setCheckedPin] = useState(PIN);
  const [source, setSource] = useState<Observation>();
  const [retailers, setRetailers] = useState<Retailer[]>([]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [pendingTarget, setPendingTarget] = useState<string>();
  const loading = pendingTarget === "all";
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const lastUrl = useRef("");

  async function run(url: string, requestedPin: string, retailer?: string) {
    request.current?.abort();
    const active = new AbortController();
    request.current = active;
    setError("");
    setPendingTarget(retailer ?? "all");
    if (!retailer) {
      lastUrl.current = url;
      setCheckedPin(requestedPin);
      setSource(undefined);
      setRetailers([]);
      setResults({});
    }
    try {
      await readComparison(url, requestedPin, retailer, active.signal, event => {
        if (event.type === "source") {
          lastUrl.current = event.observation.url;
          setSource(event.observation);
          setRetailers(event.retailers);
          if (event.resetRetailers) setResults({});
        }
        if (event.type === "retailer") {
          const { result } = event;
          setResults(previous => ({ ...previous, [result.retailer.host]: result }));
        }
        if (event.type === "error") setError(event.message);
      });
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
    const requestedPin = pin.trim() || PIN;
    if (!PIN_FORMAT.test(requestedPin)) {
      setError("Enter a valid 6-digit Indian PIN.");
      return;
    }
    void run(url, requestedPin);
  }

  const extras = Object.values(results).filter(result => result.extra);
  return (
    <main className="shell">
      <header className="brand-bar">
        <span className="wordmark">Retail Match</span>
        <span className="pin">{checkedPin === PIN ? "Mumbai" : "Delivery PIN"} <strong>{checkedPin}</strong></span>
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
          <DeliveryLocation pin={pin} onChange={setPin} />
        </form>
      </section>
      {loading && !source && <p className="feedback" role="status">Reading the Amazon listing…</p>}
      {error && <p className="feedback error" role="alert">{error}</p>}
      {source && (
        <div className="results" aria-live="polite">
          <AmazonCard source={source} loading={loading} />
          <section aria-labelledby="comparison-title">
            <h2 className="section-heading" id="comparison-title">Compare stores</h2>
            <div className="cards">
              {retailers.map(retailer => (
                <Card key={retailer.host} retailer={retailer} result={results[retailer.host]}
                  source={source} pending={(loading && !results[retailer.host]) || pendingTarget === retailer.host}
                  onRetry={!pendingTarget ? () => void run(lastUrl.current, checkedPin, retailer.host) : undefined} />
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
