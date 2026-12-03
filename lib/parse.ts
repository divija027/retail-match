import { amazonUrl, CASIO, MYNTRA, normalized, PIN, productUrl, TRUKE, watchModelKey, type Category, type Identity, type Observation } from "./domain.ts";

export type ProductPage = { url: string; title: string; text: string };
const unavailablePage = /^(?:amazon\.in|site maintenance|just a moment|sorry! something went wrong|page not found|access denied|robot check)$/i;

const brands = /^(?:buy\s+)?(Samsung|Apple|Realme|Redmi|Xiaomi|POCO|Nothing|Motorola|OnePlus|Vivo|OPPO|iQOO|Google|Nokia|Sony|LG|TCL|Hisense|Panasonic|Haier|Acer|Toshiba|Vu|Infinix|Lava|Tecno|Nike|Adidas|Puma|Reebok|Skechers|ASICS|New Balance|U\.S\. Polo Assn\.?|Levi.s|H&M|Decathlon|boAt|truke|Havells|Bombay Shaving Company|Casio|Titan|Timex|Fastrack|Fossil|Seiko|Citizen)\b/i;
const havellsModel = /\b(?:BT|BG|GS|ST)[ -]?\d{4}[A-Z]{0,2}(?![a-z0-9-])/i;
const trukeMega = /\bMega[ -]*(\d{1,3})(?:[ -]+(Pro|Plus|ANC|Lite|Max|Ultra|SE))?\b(?![a-z0-9-])/i;

function clean(line: string) {
  return line.replace(/^\s*[-*+#>]+\s*/, "").replace(/^\s*[+#]+\s*/, "")
    .replace(/\[(.*?)\]\([^)]*\)/g, "$1").replace(/[*`]/g, "").trim();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const watchAccessory = /\b(?:screen guard|protector|tempered glass|replacement (?:strap|band)|watch (?:strap|band|case|cover)(?!\s+(?:with|and)))\b/i;

export function extractFact(lines: string[], labels: string[]): string | null {
  for (const label of labels) {
    const key = new RegExp("^" + escape(label) + "\\s*[:：]\\s*(.+)$", "i");
    let nextLine: string | undefined;
    for (const [i, line] of lines.entries()) {
      const cells = line.split("|").map(x => x.trim()).filter(Boolean);
      if (line.startsWith("|") && cells[0]?.toLowerCase() === label.toLowerCase() && cells[1]) return cells[1].slice(0, 140);
      const inline = line.match(key)?.[1];
      if (inline) return inline.slice(0, 140);
      const candidate = lines[i + 1];
      if (line.replace(/\s*[:：]$/, "").toLowerCase() === label.toLowerCase()
        && candidate && candidate.length < 120 && !/^visit the .+ store$/i.test(candidate)) nextLine ??= candidate;
    }
    if (nextLine) return nextLine;
  }
  return null;
}

export function categoryOf(name: string): Category | null {
  name = name.split(/\b(?:for|compatible with|designed for)\b/i, 1)[0];
  if (/\b(?:tv|television)\s+(?:stand|wall mount|remote|cover)\b/i.test(name)
    || /\b(?:iphone|smartphone|phone)\s+(?:(?!with\b|includes?\b)[\w-]+\s+){0,5}(?:case|cover|protector|charger|adapter|stand)\b/i.test(name)) return null;
  if (/\b(?:televisions?|tizen tv|smart tv|google tv|led tv|\d{2}\s*(?:inch|inches)\b.*(?:HD|OLED|QLED))\b/i.test(name)) return "tv";
  if (/\b(?:smartphones?|mobile phones?|iphone|galaxy\s+[AMSZ]\d+|pixel\s+\d+|[48]GB\s+RAM\b.*\d{2,4}\s*GB|Android\s*phone)\b/i.test(name)) return "phone";
  if (/\b(?:sneakers?|shoes|trainers?|footwear)\b/i.test(name)) return "sneakers";
  if (/\b(?:t[- ]?shirts?|polos?|jerseys?)\b/i.test(name)) return "apparel";
  if (/\b(?:watches|watch|wristwatch)\b/i.test(name) && !watchAccessory.test(name)) return "watch";
  return null;
}

export function modelFromTitle(name: string, category: Category | null): string | null {
  if (category === "tv") return name.match(/\b(?:[A-Z]{2}\d{2}[A-Z][A-Z0-9]{3,}|(?:K|KD|XR|KDL)-\d{2}[A-Z0-9]{3,}|\d{2}[A-Z]{1,3}\d[A-Z0-9-]{1,})\b/i)?.[0] ?? null;
  if (category === "phone") return name.match(/\b(?:iPhone\s+(?:\d+[a-z]?|SE)(?:\s+(?:Pro Max|Pro|Plus|mini|Air))?|(?:Google\s+)?Pixel\s+\d+[a-z]?(?:\s+(?:Pro XL|Pro|Fold))?|(?:Samsung\s+)?Galaxy\s+[A-Z]\d+[a-z]?(?:\s+(?:FE|Ultra|Plus)|\+)?)(?=\s|[,|()-]|$)/i)?.[0]?.replace(/^(?:Google|Samsung)\s+/i, "") ?? null;
  if (category === "sneakers" || category === "apparel") return name.match(/\b[A-Z]{2}\d{4}-\d{3}\b/)?.[0] ?? null;
  if (category === "watch") return name.match(/\b[A-Z]{1,5}[- ]?\d{2,4}[A-Z]{0,5}[- ]\d[A-Z0-9]{0,5}\b/i)?.[0]?.toUpperCase() ?? null;
  if (/\btrimmers?\b/i.test(name)) {
    const powerPlay = name.match(/\b(?:(Combat|Pro|Plus)\s+)?Power Play (?:NXT|Next)(?:\s+(Combat|Pro|Plus))?\b/i);
    if (powerPlay) return ["Power Play NXT", powerPlay[1] ?? powerPlay[2]].filter(Boolean).join(" ");
  }
  if (/\b(?:havells|trimmer)\b/i.test(name)) {
    const code = name.match(havellsModel)?.[0];
    if (code) return code.replace(/[ -]/g, "").toUpperCase();
  }
  return /^(?:buy\s+)?boAt\b/i.test(name)
    ? name.match(/\bAirdopes\s+(?:(?:Plus|Ultra|Pro|Supreme)\s+)?\d{3,4}[A-Z]?(?:\s+(?:ANC|Pro|Elite))?\b/i)?.[0] ?? null
    : null;
}

export function readSize(value: string | null): string | null {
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

function productName(title: string) {
  return title.replace(/\s*:\s*Amazon\.in(?:\s*:.*)?$/i, "").replace(/\s+Online at best Prices.*$/i, "").trim();
}

const gtinCheckDigit = (digits: string) => (10 - Array.from(digits).reverse()
  .reduce((sum, digit, i) => sum + Number(digit) * (i % 2 === 0 ? 3 : 1), 0) % 10) % 10;

function standardProductCode(lines: string[]) {
  const isbn13 = extractFact(lines, ["ISBN-13", "ISBN 13"])?.replace(/[-\s]/g, "");
  const isbn10 = extractFact(lines, ["ISBN-10", "ISBN 10", "ISBN"])?.replace(/[-\s]/g, "").toUpperCase();
  let code = isbn13 ?? (isbn10?.length === 13 ? isbn10 : undefined);
  if (!code && isbn10 && /^\d{9}[\dX]$/.test(isbn10)) {
    const sum = Array.from(isbn10).reduce((total, digit, i) => total + (digit === "X" ? 10 : Number(digit)) * (10 - i), 0);
    if (sum % 11 === 0) {
      const base = "978" + isbn10.slice(0, -1);
      code = base + gtinCheckDigit(base);
    }
  }
  code ??= extractFact(lines, ["GTIN", "EAN", "UPC", "GTIN-13", "GTIN-14", "EAN-13", "UPC-A"])?.replace(/[-\s]/g, "");
  if (!code || !/^(?:\d{8}|\d{12,14})$/.test(code) || /^0+$/.test(code)) return undefined;
  return gtinCheckDigit(code.slice(0, -1)) === Number(code.at(-1)) ? code.padStart(14, "0") : undefined;
}

function modelFact(value: string | null) {
  return value && value.length >= 3 && !/^(?:n\/?a|none|null|unknown|not applicable|generic|standard|default|no model|[-.]+)$/i.test(value)
    ? value : null;
}

function generalVariants(name: string, lines: string[]) {
  const variants: Record<string, string> = {};
  const pack = name.match(/\b(?:pack|set)\s+of\s+(\d+)\b/i)?.[1]
    ?? name.match(/\b(\d+)\s*[- ]?\s*(?:pack|count|pieces?)\b/i)?.[1]
    ?? name.match(/\b(\d+)\s*[x×]\s*(?=\d+(?:\.\d+)?\s*(?:ml|l|g|kg)\b)/i)?.[1]
    ?? extractFact(lines, ["Pack Size", "Number of Items", "Item Package Quantity"])?.match(/^\d+$/)?.[0];
  if (pack) variants.pack = String(Number(pack));
  const amountPattern = /\b(\d+(?:\.\d+)?)\s*(ml|l|g|kg)\b/i;
  const written = [name, extractFact(lines, ["Net Quantity", "Net Weight", "Item Volume", "Capacity"])];
  for (const value of written) {
    const measurement = value?.match(amountPattern);
    if (!measurement) continue;
    const [, digits, units] = measurement;
    const unit = units.toLowerCase();
    const type = unit === "ml" || unit === "l" ? "volume" : "weight";
    variants[type] ??= String(Math.round(Number(digits) * (unit === "l" || unit === "kg" ? 1000 : 1) * 1000) / 1000);
  }
  const edition = name.match(/\b(?:paperback|hardcover|kindle edition|board book|spiral-bound|audiobook)\b/i)?.[0];
  if (edition) variants.format = edition.toLowerCase();
  const labels = { size: ["Selected Size", "Size"], flavour: ["Flavour", "Flavor"], scent: ["Scent"],
    edition: ["Edition"], format: ["Format", "Binding"] };
  for (const [key, names] of Object.entries(labels)) {
    const value = extractFact(lines, names);
    if (value) variants[key] = value.toLowerCase().replace(/\s+/g, " ");
  }
  return variants;
}

export function parseIdentity(name: string, lines: string[]): Identity {
  const classified = categoryOf(name) ?? categoryOf(extractFact(lines, ["Category", "Product Type"]) ?? "");
  const category = classified === "watch" && watchAccessory.test(name) ? null : classified;
  const brand = extractFact(lines, ["Brand", "Brand Name"]) ?? name.match(brands)?.[1] ?? null;
  const modelLabels = ["Item model number", "Model Number", "Model No.", "Manufacturer Part Number", "MPN", "Style Code", "Style Number", "Article Number", "Model ID"];
  const fromTitle = modelFromTitle(name, category);
  const mainTitle = name.split(/\b(?:for|compatible with|designed for)\b/i, 1)[0];
  const mega = !category && normalized(brand ?? "") === "truke" && /\b(?:earbuds?|tws|headsets?)\b/i.test(mainTitle)
    ? mainTitle.match(trukeMega) : null;
  const modelName = mega ? ["Mega", mega[1], mega[2]].filter(Boolean).join(" ")
    : fromTitle?.startsWith("Power Play NXT") ? fromTitle : undefined;
  const modelLabel = modelFact(extractFact(lines, modelLabels));
  const watchCode = category === "watch" && normalized(brand ?? "") === "casio"
    ? [name, extractFact(lines, ["Indian Product Code", "Style Code", "SKU"]), modelLabel]
      .find(value => value?.match(/\b[A-Z]\d{3,4}\b/i))?.match(/\b[A-Z]\d{3,4}\b/i)?.[0].toUpperCase() : undefined;
  const groomingCode = brand && normalized(brand) === "havells" && modelLabel?.match(havellsModel)?.[0];
  const model = category === "phone" ? fromTitle ?? modelFact(extractFact(lines, ["Model Name", ...modelLabels]))
    : category === "watch" ? fromTitle ?? modelFromTitle(modelLabel ?? "", category)
      ?? (normalized(brand ?? "") !== "casio" ? modelLabel : null)
    : groomingCode ? groomingCode.replace(/[ -]/g, "").toUpperCase()
    : modelName ? modelLabel ?? modelName
    : !category && fromTitle ? fromTitle
    : modelLabel ?? fromTitle
      ?? (!category ? modelFact(extractFact(lines, ["Model Name"])) : null);
  const memory = name.match(/\b(\d{1,2})\s*(?:GB)?\s*\+\s*(\d{2,4})\s*GB\b/i);
  const titleColour = modelName ? name.match(/[-–,(]\s*(black|blue|green|red|grey|gray|white)\b/i)?.[1]
    : !category && brand && normalized(brand) === "boat"
      ? name.match(/\(([\w ]*\b(?:black|white|green|blue|pink|grey|gray|red|purple|brown|beige))\)\s*$/i)?.[1] : undefined;
  return {
    name, category, brand, model, ...(modelName && { modelName }), ...(watchCode && { watchCode }),
    screen: category === "tv" ? inches(extractFact(lines, ["Screen Size in Inches", "Screen Size", "Display Size"])) ?? inches(name) : null,
    ram: category === "phone" ? gb(extractFact(lines, ["RAM", "RAM Memory Installed Size", "RAM Size", "Memory RAM"]))
      ?? gb(name.match(/\b\d{1,2}\s*GB\s*(?=RAM\b)/i)?.[0] ?? null) ?? (memory ? Number(memory[1]) : null) : null,
    storage: category === "phone" ? gb(extractFact(lines, ["Internal Storage", "Memory Storage Capacity", "Storage Capacity", "Storage", "ROM"]))
      ?? (memory ? Number(memory[2]) : gb(name.match(/\b\d{2,4}\s*GB\b|\b\d\s*TB\b/i)?.[0] ?? null)) : null,
    colour: extractFact(lines, ["Selected Colour", "Selected Color", "Brand Colour", "Brand Color", "Select Colour", "Select Color",
      "Colour Name", "Color Name", "Colour", "Color", "Colourway", "Colorway", "Choose your color", "Choose your colour"])
      ?? titleColour ?? null,
    size: readSize(extractFact(lines, ["Selected Size", "Size"])),
    ...(!category && { productCode: standardProductCode(lines), variants: generalVariants(name, lines) }),
  };
}

export function parseProduct(page: ProductPage, selectedSize?: string | null, pin = PIN): Observation | null {
  if (!page.title.trim() || unavailablePage.test(page.title.trim()) || page.text.length < 170) return null;
  const text = page.text.replace(/\\([_*|])/g, "$1");
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean).slice(0, 900);
  const amazon = !!amazonUrl(page.url);
  const casio = !!productUrl(page.url, CASIO);
  const myntra = !!productUrl(page.url, MYNTRA);
  const truke = !!productUrl(page.url, TRUKE);
  const title = productName(page.title);
  const titleModel = amazon ? modelFromTitle(title, categoryOf(title)) : null;
  const heading = titleModel && categoryOf(title) === "watch" ? text.match(/^# +(.{14,360})$/m)?.[1]?.trim() : null;
  const headingModel = heading && modelFromTitle(heading, "watch");
  const name = heading && headingModel && titleModel && watchModelKey(headingModel) === watchModelKey(titleModel) ? heading : title;
  const identity = parseIdentity(name, casio ? ["Brand: Casio", "Product Type: Watch", ...lines]
    : truke ? ["Brand: Truke", ...lines]
    : myntra && URL.parse(page.url)?.pathname.startsWith("/watches/") ? ["Product Type: Watch", ...lines] : lines);
  const close = lines.findIndex(line => {
    const a = name.toLowerCase().replace(/^buy\s+/, "");
    const v = line.toLowerCase().replace(/^buy\s+/, "");
    return v.length > 22 && (v.startsWith(a.slice(0, 65)) || a.startsWith(v.slice(0, 65)));
  });
  const offerLines = close < 0 ? lines.slice(0, 40) : lines.slice(close, close + 52);
  const purchaseText = offerLines.join("\n");
  const general = lines.slice(Math.max(close - 32, 0), Math.max(close, 0) + 55);
  const buyBox = text.match(/"desktop_buybox_group_1"\s*:\s*\[\s*\{[^{}]{0,600}?"priceAmount"\s*:\s*(\d+(?:\.\d+)?)/i)?.[1];
  const currency = "(?:₹|Rs\\.?(?=\\s|\\d)|INR)\\s*";
  const explicit = purchaseText.match(new RegExp("(?:One-time purchase|Selling price|Offer price|Special Price|Sale price|^Price)\\s*:?\\s*" + currency + rupees, "im"))?.[1];
  const plain = offerLines.find(line => /^₹\s*\d/.test(line) && !/EMI|credit card|cashback|per month|\soff\b/i.test(line))
    ?.match(new RegExp("^₹\\s*" + rupees))?.[1];
  const fee = purchaseText.match(new RegExp("\\+?₹\\s*" + rupees + "\\s+(?:Protect Promise Fee|Platform Fee)", "i"))?.[1];
  const price = buyBox ?? explicit ?? (amazon && identity.category === "watch" && close < 0 ? undefined : plain);
  const reference = (casio ? lines.join("\n") : purchaseText)
    .match(new RegExp("^(?:M\\.?R\\.?P\\.?|Maximum Retail Price)\\s*:?\\s*" + currency + rupees, "im"))?.[1];
  const pinLine = general.findIndex(line => new RegExp("(?:Deliver(?:ing|y)?\\s+(?:to|at)|PIN(?:CODE)?\\s*:)\\s*.{0,36}\\b" + pin + "\\b", "i").test(line));
  const scoped = general.slice(Math.max(0, pinLine - 5), pinLine + 13)
    .filter(line => !/exchange|installation|bank offer/i.test(line)).join("\n");
  const pinVerified = pinLine >= 0;
  const stockText = offerLines.filter(line => !/exchange|installation|bank offer/i.test(line)).join("\n");
  const size = selectedSize ?? identity.size;
  const sizeVerified = size ? identity.size?.toLowerCase() === size.toLowerCase()
    : identity.category !== "sneakers" && identity.category !== "apparel";
  const soldOut = sizeVerified && /^(?:currently unavailable\.?|out of stock\.?|sold out\.?|this product is currently sold out\.?|notify me when the product is available\.?)$/im.test(stockText);
  const inStock = sizeVerified && (/^in stock\.?$/im.test(stockText)
    || (myntra && identity.category === "watch" && price && /^add to bag$/im.test(stockText)));
  const restricted = pinVerified && /(?:does not deliver|cannot be (?:shipped|delivered)|not deliverable|delivery unavailable)/i.test(scoped);
  const deliverable = pinVerified && !restricted && /(?:free(?: scheduled)? delivery|delivery by|deliver(?:s|ed) by|get it by|arrives by)/i.test(scoped);
  return {
    url: page.url,
    identity,
    offer: {
      price: price && !casio && !(amazon && soldOut) ? amount(price) : null,
      ...(price && amazon && soldOut ? { pagePrice: amount(price) } : {}),
      ...(reference ? { mrp: amount(reference) } : {}),
      fee: fee ? amount(fee) : /\bno additional fees\b/i.test(purchaseText) ? 0 : null,
      stock: soldOut ? "out_of_stock" : inStock ? "in_stock" : "unknown",
      delivery: restricted ? "restricted" : deliverable ? "deliverable" : "unknown",
      checkedSize: sizeVerified ? size : null,
      checkedAt: new Date().toISOString(),
    },
  };
}
