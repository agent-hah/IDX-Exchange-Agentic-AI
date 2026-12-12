import { test } from "node:test";
import assert from "node:assert/strict";
import { checkContent } from "../../src/agents/email/guard.ts";
import { esc, parsePhotoUrls, safeUrl } from "../../src/agents/email/html.ts";
import { CANCEL_DRAFT, SEND_DRAFT, emailKind, isEmailRequest } from "../../src/agents/email/intent.ts";
import {
  listingAlertEmail,
  marketReportEmail,
  propertySummaryEmail,
  recommendationDigestEmail,
  type EmailListing,
  type WeeklyReportData,
} from "../../src/agents/email/templates.ts";
import type { MarketReport, MarketSummary } from "../../src/agents/marketStats/queries.ts";
import { classify, planTasks } from "../../src/orchestrator/plan.ts";

/** Week 11 — email templates, HTML safety, and recognizing email requests. */

const summary = (over: Partial<MarketSummary> = {}): MarketSummary => ({
  sold_count: 120,
  avg_close_price: 1_300_000,
  median_close_price: 1_250_000,
  avg_price_per_sqft: 820,
  median_price_per_sqft: 800,
  avg_dom: 24,
  median_dom: 14,
  list_to_close_pct: 100.4,
  orig_list_to_close_pct: 98.9,
  pct_at_or_above_list: 55.0,
  ...over,
});

const report: MarketReport = {
  filters: { city: "Irvine", zip: null, subType: null, months: 12 },
  window: { start: "2025-09-17", end: "2026-09-17" },
  coverage: { data_start: "2021-01-01", first_day: "2025-09-18", covered_months: 12, truncated: false, yoy_available: true },
  current: summary(),
  priorYear: summary({ sold_count: 110, median_close_price: 1_200_000 }),
  window_change: null,
  yoy: { median_price_pct: 4.2, median_ppsf_pct: 3.1, median_dom_change: -2, sales_pct: 9.1 },
  trend: [
    { month: "2026-06", partial: false, sales: 30, median_price: 1_240_000, avg_price: 1_300_000, avg_ppsf: 810, avg_dom: 20, list_to_close_pct: 100, mom_change_pct: null },
    { month: "2026-07", partial: false, sales: 28, median_price: 1_260_000, avg_price: 1_310_000, avg_ppsf: 815, avg_dom: 22, list_to_close_pct: 100.2, mom_change_pct: 1.6 },
  ],
  inventory: { active_count: 300, months_of_supply: 2.5 },
};

const weekly: WeeklyReportData = {
  report,
  week: summary({ sold_count: 9, median_close_price: 1_310_000 }),
  prevWeek: summary({ sold_count: 6, median_close_price: 1_200_000 }),
  weekStart: "2026-09-11",
  weekEnd: "2026-09-17",
  recentSales: [{ address: "1 <b>Main</b> St", closeDate: "2026-09-16", closePrice: 1_150_000, beds: 3, sqft: 1500, dom: 9 }],
};

const listing = (i: number, over: Partial<EmailListing> = {}): EmailListing => ({
  L_ListingID: `OC${i}`,
  L_Address: `${i} Fox Hollow`,
  L_City: "Irvine",
  price: 900_000 + i,
  beds: 3,
  baths: 2,
  sqft: 1200,
  type: "Condominium",
  DaysOnMarket: i,
  photo: null,
  ...over,
});

test("weekly market report: subject, this week vs last week, 12-month stats, read, source", () => {
  const e = marketReportEmail(weekly);
  assert.equal(e.subject, "Weekly market report: Irvine (week ending Sep 17, 2026)");
  assert.match(e.html, /This week/);
  assert.match(e.html, /\$1\.31M \(\+9\.2% vs prior week\)/);
  assert.match(e.html, /9 \(\+50\.0% vs prior week\)/);
  assert.match(e.html, /Last 12 months \(Sep 18, 2025 – Sep 17, 2026\)/);
  const short = marketReportEmail({ ...weekly, report: { ...report, coverage: { ...report.coverage, first_day: "2026-03-18", data_start: "2026-03-18", covered_months: 6, truncated: true } } });
  assert.match(short.text, /^Last ~6 months \(Mar 18, 2026 – Sep 17, 2026; the data starts Mar 18, 2026\):$/m);
  assert.match(e.html, /\+4\.2% YoY/);
  assert.match(e.html, /Seller&#39;s market|Leaning seller&#39;s market/);
  assert.match(e.text, /Seller's market|Leaning seller's market/);
  assert.match(e.html, /california_sold/);
  assert.match(e.text, /This week:\n  Closed sales: 9/);
  assert.equal(checkContent(e).ok, true);
});

test("templates escape database text (no HTML injection)", () => {
  const e = marketReportEmail(weekly);
  assert.ok(!e.html.includes("<b>Main</b>"));
  assert.match(e.html, /1 &lt;b&gt;Main&lt;\/b&gt; St/);
  const evil = listing(1, { L_Address: `<img src=x onerror="alert(1)">`, photo: "javascript:alert(1)" });
  const alert = listingAlertEmail({ label: "Irvine", listings: [evil], newOnly: false });
  assert.ok(!alert.html.includes("<img src=x"));
  assert.ok(!alert.html.includes("javascript:"));
  assert.equal(checkContent(alert).ok, true);
});

test("listing alert: at most 10 listings, photos only from http(s)", () => {
  const many = Array.from({ length: 30 }, (_, i) => listing(i + 1, { photo: i === 0 ? "https://cdn.example.com/p/1.jpg" : null }));
  const e = listingAlertEmail({ label: "Irvine · up to $1,000,000", listings: many, newOnly: true });
  assert.equal(e.subject, "10 new listings: Irvine · up to $1,000,000");
  assert.equal((e.html.match(/Fox Hollow/g) ?? []).length, 10);
  assert.match(e.html, /<img src="https:\/\/cdn\.example\.com\/p\/1\.jpg"/);
  assert.match(e.html, /haven&#39;t been sent before/);
  assert.match(e.text, /^1\. 1 Fox Hollow, Irvine/m);
});

test("property summary: photos, price per sqft, comp verdict, remarks", () => {
  const e = propertySummaryEmail({
    listing: {
      ...listing(7),
      L_Zip: "92618",
      YearBuilt: 1999,
      remarks: "Bright end unit <script>x</script> with a view.",
      lotSqft: 2000,
      hoaFee: 350,
      hoaFrequency: "Monthly",
      agent: "Pat Agent",
      office: "Acme Realty",
      photos: ["https://cdn.example.com/a.jpg", "https://cdn.example.com/b.jpg"],
    },
    comps: { compCount: 12, avgPpsf: 800, compPrice: 960_000, deltaPct: -6.2 },
    compWindow: "6 months ending Sep 17, 2026",
    recentSales: [],
  });
  assert.match(e.subject, /^Property summary: 7 Fox Hollow, Irvine \(\$900,007\)$/);
  assert.equal((e.html.match(/<img /g) ?? []).length, 2);
  assert.match(e.html, /6\.2% below comps/);
  assert.match(e.html, /\$750/); // 900,007 / 1,200 sqft
  assert.match(e.html, /\$350 \(Monthly\)/);
  assert.ok(!e.html.includes("<script>"));
  assert.equal(checkContent(e).ok, true);
});

test("recommendation digest: match scores and comp checks", () => {
  const e = recommendationDigestEmail({
    result: {
      target: listing(2),
      recommendations: [
        { listing: listing(3), score: { total: 97 } as never, comps: { compCount: 2, avgPpsf: null, compPrice: null, deltaPct: null } },
        { listing: listing(4), score: { total: 88 } as never, comps: { compCount: 10, avgPpsf: 790, compPrice: 950_000, deltaPct: 1 } },
      ],
      semanticAvailable: true,
      compWindow: { start: "2026-03-17", end: "2026-09-17" },
    },
    compWindow: "6 months ending Sep 17, 2026",
  });
  assert.equal(e.subject, "2 homes similar to 2 Fox Hollow, Irvine");
  assert.match(e.html, /match 97\/100/);
  assert.match(e.html, /too few comparable sales/);
  assert.match(e.html, /in line with comps/);
});

test("photo parsing handles JSON arrays, objects and delimited lists", () => {
  assert.deepEqual(parsePhotoUrls('["https://a.com/1.jpg","https://a.com/2.jpg"]'), ["https://a.com/1.jpg", "https://a.com/2.jpg"]);
  assert.deepEqual(parsePhotoUrls('[{"MediaURL":"https://a.com/1.jpg"},{"url":"https://a.com/2.jpg"}]'), ["https://a.com/1.jpg", "https://a.com/2.jpg"]);
  assert.deepEqual(parsePhotoUrls("https://a.com/1.jpg,https://a.com/2.jpg|https://a.com/3.jpg\nhttps://a.com/4.jpg", 3), ["https://a.com/1.jpg", "https://a.com/2.jpg", "https://a.com/3.jpg"]);
  assert.deepEqual(parsePhotoUrls("javascript:alert(1) data:image/png;base64,xx"), []);
  assert.deepEqual(parsePhotoUrls(null), []);
  assert.equal(safeUrl("ftp://x.com/a"), null);
  assert.equal(esc(`<"'&>`), "&lt;&quot;&#39;&amp;&gt;");
});

test("recognizing email requests and which email is meant", () => {
  const cases: [string, string | null][] = [
    ["Email me the weekly market report for Irvine", "market_report"],
    ["can you email the Pasadena market stats to jane@x.com", "market_report"],
    ["Save this search and email me new listings", "listing_alert"],
    ["set up listing alerts for this search", "listing_alert"],
    ["email me a summary of #2", "property_summary"],
    ["email me the details of the first one", "property_summary"],
    ["email me homes similar to #2", "recommendation_digest"],
    ["email me something", null],
  ];
  for (const [text, kind] of cases) {
    assert.equal(emailKind(text), kind, text);
  }
  for (const yes of ["Email me the Irvine report", "jane@example.com", "send it", "Yes, send it!", "cancel", "don't send it", "save this search"]) {
    assert.ok(isEmailRequest(yes), yes);
  }
  for (const no of ["Find 3-bedroom homes in Irvine", "What does DOM mean?", "Is now a good time to buy in San Diego?", "more like #2"]) {
    assert.ok(!isEmailRequest(no), no);
  }
  assert.ok(SEND_DRAFT.test("go ahead and send the email"));
  assert.ok(!SEND_DRAFT.test("send me homes in Irvine"));
  assert.ok(CANCEL_DRAFT.test("No, discard the draft."));
});

test("orchestrator routes email requests to the email agent, and splits mixed ones", () => {
  assert.equal(classify("Email me the weekly market report for Irvine"), "email");
  assert.equal(classify("Is now a good time to buy in Irvine?"), "market_stats");
  assert.deepEqual(
    planTasks("Find 3-bedroom homes in Irvine and email me the weekly market report").map((t) => t.intent),
    ["property_search", "email"],
  );
});
