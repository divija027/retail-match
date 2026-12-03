"use client";

import { useRef, useState, type FormEvent } from "react";
import { AMAZON_LINK_ERROR, amazonShortUrl, amazonUrl, PIN, PIN_FORMAT, type CompareEvent, type Observation, type Offer, type Result } from "../lib/domain.ts";

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const timestamp = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const statuses = {
  in_stock: "In stock",
  out_of_stock: "Out of stock",
  not_deliverable: "Doesn’t deliver here",
  unverified: "Availability unverified",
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

function AmazonCard({ source }: { source: Observation }) {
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
        <p className="detail">{availability}</p>
        <a href={source.url} target="_blank" rel="noreferrer">Open Amazon listing <span aria-hidden="true">↗</span></a>
      </div>
      <Price observation={source} />
    </section>
  );
}

function Card({ result, source }: { result: Result; source?: Observation }) {
  const { retailer, observation, status, reason } = result;
  const amazonTotal = verifiedTotal(source?.offer);
  const retailerTotal = status === "in_stock" ? verifiedTotal(observation.offer) : null;
  const delta = amazonTotal !== null && retailerTotal !== null ? retailerTotal - amazonTotal : null;
  return (
    <article className="card retailer-card">
      <div className="retailer-head">
        <h3>{retailer.name}</h3>
        <span className={"status " + status}>{statuses[status]}</span>
      </div>
      <p className="detail">{observation.identity.name}</p>
      <Price observation={observation} />
      {delta !== null && <p className="detail">{delta === 0 ? "Same total as Amazon"
        : money.format(Math.abs(delta) / 100) + (delta < 0 ? " less than Amazon" : " more than Amazon")}</p>}
      {reason && <p className="detail">{reason}</p>}
      <div className="card-footer">
        <a href={observation.url} target="_blank" rel="noreferrer">Open product <span aria-hidden="true">↗</span></a>
        <span className="detail">{timestamp.format(new Date(observation.offer.checkedAt))} IST</span>
      </div>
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

async function readComparison(url: string, pin: string, signal: AbortSignal, emit: (event: CompareEvent) => void) {
  const response = await fetch("/api/compare", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, pin }), signal,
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
  const [pin, setPin] = useState("");
  const [checkedPin, setCheckedPin] = useState(PIN);
  const [source, setSource] = useState<Observation>();
  const [results, setResults] = useState<Record<number, Result>>({});
  const [similar, setSimilar] = useState<Result[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);

  async function run(url: string, requestedPin: string) {
    request.current?.abort();
    const active = new AbortController();
    request.current = active;
    setError("");
    setLoading(true);
    setCheckedPin(requestedPin);
    setSource(undefined);
    setResults({});
    setSimilar([]);
    try {
      await readComparison(url, requestedPin, active.signal, event => {
        if (event.type === "source") setSource(event.observation);
        if (event.type === "retailer") {
          setResults(previous => ({ ...previous, [event.position]: event.result }));
        }
        if (event.type === "similar") setSimilar(event.results);
        if (event.type === "error") setError(event.message);
      });
    } catch (failure) {
      if (!active.signal.aborted) setError(failure instanceof Error ? failure.message : "Comparison failed. Try again.");
    } finally {
      if (request.current === active) {
        setLoading(false);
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

  const matches = Object.values(results);
  const showingSimilar = !loading && matches.length === 0 && similar.length > 0;
  const listings = showingSimilar ? similar : matches;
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
          <AmazonCard source={source} />
          <section aria-labelledby="comparison-title">
            <h2 className="section-heading" id="comparison-title">{showingSimilar ? "Similar products" : "Matching listings"}</h2>
            {loading && <p className="feedback" role="status">Checking Flipkart and the top search results…</p>}
            {showingSimilar && <p className="feedback">No exact match was verified.</p>}
            {!loading && !error && listings.length === 0 && <p className="feedback">No matching or similar listings verified in the search results.</p>}
            {listings.length > 0 && (
              <div className="cards">{listings.map(result => (
                <Card key={result.observation.url} result={result} source={showingSimilar ? undefined : source} />
              ))}</div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
