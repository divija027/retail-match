import type { Identity } from "./domain.ts";

// Hard facts are decided here, in code. The LLM judge only sees candidates that pass,
// and only for model or colour equivalence that these rules mark "judge".

const words = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const squash = (s: string) => words(s).replace(/ /g, "");
export const codeKey = (s: string) => s.normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "");
const digitGroups = (s: string) => codeKey(s).match(/\d+/g)?.join(".") ?? "";
const skeleton = (s: string) => squash(s).replace(/[aeiou]/g, "");
const components = (s: string) => s.split(/[/\\|,()&+]|-/).map(squash).filter(Boolean);

export function gb(text: string | null | undefined): number | null {
  const m = text?.match(/(\d+(?:\.\d+)?)\s*(TB|GB)\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (m[2].toUpperCase() === "TB") return n * 1024;
  return n >= 1000 && n % 1000 === 0 ? (n / 1000) * 1024 : n; // "1000 GB" is how Amazon writes 1 TB
}

export function inches(text: string | null | undefined): number | null {
  const m = text?.match(/(\d{2,3}(?:\.\d+)?)\s*(?:inch(?:es)?\b|in\b|″|")/i) ?? text?.match(/^\s*(\d{2,3}(?:\.\d+)?)\s*$/);
  return m ? Number(m[1]) : null;
}

export const sameBrand = (a: string, b: string) => squash(a) === squash(b);

const BASIC = new Set(("black white grey gray silver gold blue navy red maroon green olive yellow orange pink purple violet "
  + "brown beige khaki cream tan teal turquoise peach lavender multi multicolor multicolour off light dark").split(" "));
const generic = (c: string) => words(c).split(" ").every(w => BASIC.has(w));

export function colourVerdict(a: Identity, b: Identity): "same" | "different" | "judge" | "n/a" {
  if (!a.colour || !b.colour) return "n/a";
  const [x, y] = [a.colour, b.colour];
  if (squash(x) === squash(y) || skeleton(x) === skeleton(y)) return "same"; // MVE = Mauve
  if (components(x)[0] === squash(y) || components(y)[0] === squash(x)) return "same"; // Shimmer ⊂ SHIMMER/LT COGNAC-SAIL
  if (generic(x) && b.colourFamily && squash(b.colourFamily) === squash(x)) return "same";
  if (generic(y) && a.colourFamily && squash(a.colourFamily) === squash(y)) return "same";
  if (!generic(x) && !generic(y)) return "different"; // two specific shade names: Blush Red ≠ Rose Red
  if (generic(x) && generic(y)) return words(x).split(" ").some(w => words(y).split(" ").includes(w)) ? "judge" : "different";
  return "judge"; // a family on one side vs a colourway on the other: Off White vs Sail
}

const codes = (i: Identity) => i.codes.map(codeKey).filter(k => k.length >= 4 && /\d/.test(k));

export function modelVerdict(a: Identity, b: Identity): "same" | "different" | "judge" {
  const [ka, kb] = [codes(a), codes(b)];
  // A store may append a letter or two (M9166 → M9166C); a suffix with digits is another model (K-55S25B → K-55S25BM2).
  const close = (x: string, y: string) => {
    const [short, long] = x.length <= y.length ? [x, y] : [y, x];
    return long === short || (short.length >= 5 && long.startsWith(short) && /^[A-Z]{1,2}$/.test(long.slice(short.length)));
  };
  if (ka.some(x => kb.some(y => close(x, y)))) return "same";
  // Same letters, then a same-length number that differs: another model (Chuck Taylor Ox M9166 vs Hi M9160, vivo V2521 vs V2571).
  // Read from the raw code, where a separator ends the number (HJ9198-200 is HJ + 9198).
  const shape = (code: string) => { const m = code.normalize("NFKC").toUpperCase().match(/^([^0-9]*)(\d+)/); return m ? [codeKey(m[1]), m[2]] : null; };
  const clash = (x: string, y: string) => { const [p, q] = [shape(x), shape(y)]; return !!p?.[0] && !!q && p[0] === q[0] && p[1].length === q[1].length && p[1] !== q[1]; };
  if (a.codes.some(x => b.codes.some(y => clash(x, y)))) return "different";
  // TV model numbers are structured: different digit groups mean a different model (UE86 vs UE84).
  if (a.category === "tv" && ka.length && kb.length && ka.every(x => kb.every(y => digitGroups(x) !== digitGroups(y)))) return "different";
  // Both name the same marketed model (Flipkart "Model Name", Croma "Model Series", Myntra "Collection Name").
  if (a.model && b.model && squash(a.model).length >= 4 && squash(a.model) === squash(b.model)) return "same";
  return "judge";
}

const genderOk = (a: Identity, b: Identity) =>
  !a.gender || !b.gender || a.gender === b.gender || a.gender === "unisex" || b.gender === "unisex";

export type Check = { ok: false; why: string } | { ok: true; model: "same" | "judge"; colour: "same" | "judge" | "n/a" };

export function hardCheck(src: Identity, cand: Identity): Check {
  const no = (why: string): Check => ({ ok: false, why });
  if (src.category && cand.category && src.category !== cand.category) return no("different kind of product");
  if (!src.brand || !cand.brand || !sameBrand(src.brand, cand.brand)) return no("different brand");
  if (!genderOk(src, cand)) return no("different gender");
  if (src.category === "phone") {
    if (src.storageGb !== null && cand.storageGb !== src.storageGb) return no("different storage");
    if (src.ramGb !== null && cand.ramGb !== null && src.ramGb !== cand.ramGb) return no("different RAM");
    if (src.network && cand.network && src.network !== cand.network) return no("different network (4G/5G)");
  }
  if (src.category === "tv" && (src.screenInches === null || cand.screenInches === null
    || Math.abs(src.screenInches - cand.screenInches) > 0.6)) return no("different screen size");
  const colour = colourVerdict(src, cand);
  if (colour === "different") return no("different colour");
  const model = modelVerdict(src, cand);
  if (model === "different") return no("different model");
  return { ok: true, model, colour };
}
