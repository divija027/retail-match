// Minimal pages in each store's real shape (see calibration notes in eval/golden.json).
export const state = (psi: object, nodes: object[]) =>
  `<script>window.__INITIAL_STATE__ = ${JSON.stringify({ multiWidgetState: { pageDataResponse: { pageContext: { fdpEventTracking: { events: { psi } } } }, widgetsData: { slots: nodes } } })};</script>`;
export const flipkartPage = (pid: string, title: string, selected: Record<string, string>, stock: string, variants: [string, string, string][] = [], specs: Record<string, string> = {}) => state(
  { fsn: pid, bd: "Samsung", swa: Object.entries(selected).map(([attributeName, attributeValue]) => ({ attributeName, attributeValue })),
    pls: { availabilityStatus: stock }, ppd: { finalPrice: 16325 } },
  [{ customEllipsisData_0: { value: { prependingText: title } } },
    ...Object.entries(specs).map(([name, value]) => ({ label_0: { value: { text: name } }, label_1: { value: { text: [value] } } })),
    ...variants.map(([contentTitle, productId, kind]) => ({ tracking: { contentType: kind + ":Variant", productId, contentTitle } }))]);

export const amazonPage = (asin: string, current: string, title: string, facts: Record<string, string>, map: Record<string, string[]>, dims: string[], crumbs: string) =>
  `<title>${title} : Amazon.in</title><a id="bylineInfo" href="#">Visit the Samsung Store</a><span id="productTitle"> ${title} </span>
  <div id="wayfinding-breadcrumbs_feature_div"><ul>${crumbs.split(" > ").map(c => `<li><a href="#">${c}</a></li>`).join("")}</ul></div>
  <table>${Object.entries(facts).map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</table>
  <script>var data = {"landingAsin": "${asin}", "currentAsin" : "${current}", "dimensions" : ${JSON.stringify(dims)}, "dimensionValuesDisplayData" : ${JSON.stringify(map)}};</script>`;
