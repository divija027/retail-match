import { PIN, type Category, type Identity, type Observation } from "./domain.ts";

export type ProductPage = { url: string; title: string; text: string };
const unavailablePage = /^(?:amazon\.in|site maintenance|just a moment|sorry! something went wrong|page not found|access denied|robot check)$/i;

const brands = /^(?:buy\s+)?(Samsung|Apple|Realme|Redmi|Xiaomi|POCO|Nothing|Motorola|OnePlus|Vivo|OPPO|iQOO|Google|Nokia|Sony|LG|TCL|Hisense|Panasonic|Haier|Acer|Toshiba|Vu|Infinix|Lava|Tecno|Nike|Adidas|Puma|Reebok|Skechers|ASICS|New Balance|U\.S\. Polo Assn\.?|Levi.s|H&M|Decathlon)\b/i;

function clean(line: string) {
  return line.replace(/^\s*[-*+#>]+\s*/, "").replace(/^\s*[+#]+\s*/, "")
    .replace(/\[(.*?)\]\([^)]*\)/g, "$1").replace(/[*`]/g, "").trim();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function extractFact(lines: string[], labels: string[]): string | null {
  for (const label of labels) {
    const key = new RegExp("^" + escape(label) + "\\s*[:：]\\s*(.+)$", "i");
    for (const [i, line] of lines.entries()) {
      const cells = line.split("|").map(x => x.trim()).filter(Boolean);
      if (line.startsWith("|") && cells[0]?.toLowerCase() === label.toLowerCase() && cells[1]) return cells[1].slice(0, 140);
      const inline = line.match(key)?.[1];
      if (inline) return inline.slice(0, 140);
      if (line.toLowerCase() === label.toLowerCase() && lines[i + 1] && lines[i + 1].length < 120) return lines[i + 1];
    }
  }
  return null;
}

export function categoryOf(name: string): Category | null {
  if (/\b(?:televisions?|tizen tv|smart tv|google tv|led tv|\d{2}\s*(?:inch|inches)\b.*(?:HD|OLED|QLED))\b/i.test(name)) return "tv";
  if (/\b(?:smartphones?|mobile phones?|iphone|galaxy\s+[AMSZ]\d+|pixel\s+\d+|[48]GB\s+RAM\b.*\d{2,4}\s*GB|Android\s*phone)\b/i.test(name)) return "phone";
  if (/\b(?:sneakers?|shoes|trainers?|footwear)\b/i.test(name)) return "sneakers";
  if (/\b(?:t[- ]?shirts?|polos?|jerseys?)\b/i.test(name)) return "apparel";
  return null;
}

export function modelFromTitle(name: string, category: Category | null): string | null {
  if (category === "tv") return name.match(/\b(?:[A-Z]{2}\d{2}[A-Z][A-Z0-9]{3,}|(?:K|KD|XR|KDL)-\d{2}[A-Z0-9]{3,}|\d{2}[A-Z]{1,3}\d[A-Z0-9-]{1,})\b/i)?.[0] ?? null;
  if (category === "phone") return name.match(/\b(?:iPhone\s+(?:\d+[a-z]?|SE)(?:\s+(?:Pro Max|Pro|Plus|mini|Air))?|(?:Google\s+)?Pixel\s+\d+[a-z]?(?:\s+(?:Pro XL|Pro|Fold))?|(?:Samsung\s+)?Galaxy\s+[A-Z]\d+[a-z]?(?:\s+(?:FE|Ultra|Plus)|\+)?)(?=\s|[,|()-]|$)/i)?.[0]?.replace(/^(?:Google|Samsung)\s+/i, "") ?? null;
  if (category === "sneakers" || category === "apparel") return name.match(/\b[A-Z]{2}\d{4}-\d{3}\b/)?.[0] ?? null;
  return null;
}

function readSize(value: string | null): string | null {
  const match = value?.match(/^(?:(?:UK|US|EU|IND)\s*)?(?:\d{1,2}(?:\.5)?|XS|S|M|L|XL|XXL|XXXL)(?:\s*(?:UK|US|EU|IND))?$/i);
  return match?.[0] ?? null;
}

const inches = (value: string | null) => {
  if (!value) return null;
  const v = value.match(/\b(\d{2}(?:\.\d+)?)\s*(?:inch(?:es)?|in\b|”|")/i)
    ?? value.match(/^\s*(\d{2}(?:\.\d+)?)\s*$/);
  return v ? Number(v[1]) : null;
};
const gb = (value: string | null) => {
  if (!value) return null;
  const m = value.match(/\b(\d+(?:\.\d+)?)\s*(GB|TB)\b/i) ?? value.match(/^\s*(\d+)\s*$/);
  return m ? Number(m[1]) * (m[2]?.toUpperCase() === "TB" ? 1024 : 1) : null;
};
const amount = (value: string) => Math.round(Number(value.replaceAll(",", "")) * 100);
const rupees = "([0-9][0-9,]*(?:\\.\\d{1,2})?)";

export function parseProduct(page: ProductPage, selectedSize?: string | null): Observation | null {
  if (!page.title.trim() || unavailablePage.test(page.title.trim()) || page.text.length < 170) return null;
  const text = page.text.replace(/\\([_*|])/g, "$1");
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean).slice(0, 900);
  const name = page.title.replace(/\s*:\s*Amazon\.in:.*$/i, "").replace(/\s+Online at best Prices.*$/i, "").trim();
  const category = categoryOf(name) ?? categoryOf(extractFact(lines, ["Category", "Product Type"]) ?? "");
  const model = (category === "phone" ? modelFromTitle(name, category) ?? extractFact(lines, ["Model Name", "Model Number", "Item model number"])
    : extractFact(lines, ["Item model number", "Model Number", "Model No.", "Manufacturer Part Number", "Style Code", "Style Number", "Article Number"])
      ?? modelFromTitle(name, category));
  const close = lines.findIndex(line => {
    const a = name.toLowerCase().replace(/^buy\s+/, "");
    const v = line.toLowerCase().replace(/^buy\s+/, "");
    return v.length > 22 && (v.startsWith(a.slice(0, 65)) || a.startsWith(v.slice(0, 65)));
  });
  const offerLines = close < 0 ? lines.slice(0, 40) : lines.slice(close, close + 52);
  const purchaseText = offerLines.join("\n");
  const general = lines.slice(Math.max(close - 32, 0), Math.max(close, 0) + 55);
  const brand = extractFact(lines, ["Brand", "Brand Name"]) ?? name.match(brands)?.[1] ?? null;
  const memory = name.match(/\b(\d{1,2})\s*(?:GB)?\s*\+\s*(\d{2,4})\s*GB\b/i);
  const identity: Identity = {
    name, category, brand, model,
    screen: category === "tv" ? inches(extractFact(lines, ["Screen Size in Inches", "Screen Size", "Display Size"])) ?? inches(name) : null,
    ram: category === "phone" ? gb(extractFact(lines, ["RAM", "RAM Memory Installed Size", "RAM Size", "Memory RAM"]))
      ?? gb(name.match(/\b\d{1,2}\s*GB\s*(?=RAM\b)/i)?.[0] ?? null) ?? (memory ? Number(memory[1]) : null) : null,
    storage: category === "phone" ? gb(extractFact(lines, ["Internal Storage", "Memory Storage Capacity", "Storage Capacity", "Storage", "ROM"]))
      ?? (memory ? Number(memory[2]) : gb(name.match(/\b\d{2,4}\s*GB\b|\b\d\s*TB\b/i)?.[0] ?? null)) : null,
    colour: extractFact(lines, ["Colour", "Color", "Brand Color", "Brand Colour", "Colourway", "Colorway"]),
    size: readSize(extractFact(lines, ["Selected Size", "Size"])),
  };
  const buyBox = text.match(/"desktop_buybox_group_1"\s*:\s*\[\s*\{[^{}]{0,600}?"priceAmount"\s*:\s*(\d+(?:\.\d+)?)/i)?.[1];
  const explicit = purchaseText.match(new RegExp("(?:One-time purchase|Selling price|Offer price)\\s*:?\\s*₹\\s*" + rupees, "i"))?.[1];
  const plain = offerLines.find(line => /^₹\s*\d/.test(line) && !/EMI|credit card|cashback|per month|\soff\b/i.test(line))
    ?.match(new RegExp("^₹\\s*" + rupees))?.[1];
  const fee = purchaseText.match(new RegExp("\\+?₹\\s*" + rupees + "\\s+(?:Protect Promise Fee|Platform Fee)", "i"))?.[1];
  const price = buyBox ?? explicit ?? plain;
  const pinLine = general.findIndex(line => new RegExp("(?:Deliver(?:ing|y)?\\s+(?:to|at)|PIN(?:CODE)?\\s*:)\\s*.{0,36}\\b" + PIN + "\\b", "i").test(line));
  const scoped = general.slice(Math.max(0, pinLine - 5), pinLine + 13)
    .filter(line => !/exchange|installation|bank offer/i.test(line)).join("\n");
  const pinVerified = pinLine >= 0;
  const stockText = offerLines.filter(line => !/exchange|installation|bank offer/i.test(line)).join("\n");
  const size = selectedSize ?? identity.size;
  const sizeVerified = size ? identity.size?.toLowerCase() === size.toLowerCase() : category !== "sneakers" && category !== "apparel";
  const soldOut = sizeVerified && /^(?:currently unavailable\.?|out of stock\.?|sold out\.?)$/im.test(stockText);
  const inStock = sizeVerified && /^in stock\.?$/im.test(stockText);
  const restricted = pinVerified && /(?:does not deliver|cannot be (?:shipped|delivered)|not deliverable|delivery unavailable)/i.test(scoped);
  const deliverable = pinVerified && !restricted && /(?:free(?: scheduled)? delivery|delivery by|deliver(?:s|ed) by|get it by|arrives by)/i.test(scoped);
  return {
    url: page.url,
    identity,
    offer: {
      price: price ? amount(price) : null,
      fee: fee ? amount(fee) : /\bno additional fees\b/i.test(purchaseText) ? 0 : null,
      stock: soldOut ? "out_of_stock" : inStock ? "in_stock" : "unknown",
      delivery: restricted ? "restricted" : deliverable ? "deliverable" : "unknown",
      checkedSize: sizeVerified ? size : null,
      checkedAt: new Date().toISOString(),
    },
  };
}
