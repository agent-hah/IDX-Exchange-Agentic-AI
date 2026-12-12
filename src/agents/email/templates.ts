import { describeLocation, marketRead } from "../marketStats/agent.ts";
import type { MarketReport, MarketSummary } from "../marketStats/queries.ts";
import { compVerdict, type RecommendationResult } from "../recommendation/agent.ts";
import type { CompCheck } from "../recommendation/queries.ts";
import { fmtDate, fmtInt, fmtMoney, fmtMonth, fmtPct, fmtPrice, typeLabel } from "../../utils/format.ts";
import { MAX_LISTINGS_PER_EMAIL } from "./guard.ts";
import { STANDARD_FOOTER, card, dataTable, heading, layout, paragraph, photoStrip, statTable } from "./html.ts";
import type { EmailContent } from "./types.ts";

/**
 * Week 11 — the four email templates (handbook use cases). Pure functions:
 * data in, { subject, html, text } out, so they're unit-tested without MySQL.
 */

export interface SaleRow {
  address: string;
  closeDate: string;
  closePrice: number;
  beds: number | null;
  sqft: number | null;
  dom: number | null;
}

export interface WeeklyReportData {
  report: MarketReport; // 12-month report (Week 5)
  week: MarketSummary; // the last 7 days of the data
  prevWeek: MarketSummary; // the 7 days before that
  weekStart: string; // first day of the week (YYYY-MM-DD)
  weekEnd: string; // last day (the data's latest close date)
  recentSales: SaleRow[]; // newest closings this week, at most 10
}

export interface EmailListing {
  L_ListingID: string;
  L_Address: string;
  L_City: string;
  price: number;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  type: string | null;
  DaysOnMarket: number | null;
  photo?: string | null;
}

export interface PropertyDetail extends EmailListing {
  L_Zip?: string | null;
  YearBuilt?: number | null;
  remarks?: string | null;
  lotSqft?: number | null;
  hoaFee?: number | null;
  hoaFrequency?: string | null;
  agent?: string | null;
  office?: string | null;
  photos: string[];
}

const specs = (l: EmailListing) =>
  [
    fmtPrice(l.price),
    `${l.beds ?? "?"} bd / ${l.baths !== null && l.baths !== undefined ? Number(l.baths) : "?"} ba`,
    l.sqft ? `${fmtInt(l.sqft)} sqft` : null,
    l.type ? typeLabel(l.type) : null,
  ]
    .filter(Boolean)
    .join(" · ");

const dom = (n: number | null | undefined) => (n === null || n === undefined ? null : `${n} day${Number(n) === 1 ? "" : "s"} on market`);

const delta = (curr: number | null, prev: number | null) =>
  curr === null || prev === null || prev === 0 ? "" : ` (${fmtPct(Math.round(((curr - prev) / prev) * 1000) / 10)} vs prior week)`;

// ---------------------------------------------------------------------------
// 1. Weekly market report (the handbook's Week 11 deliverable)
// ---------------------------------------------------------------------------
export function marketReportEmail(d: WeeklyReportData): EmailContent {
  const r = d.report;
  const c = r.current;
  const place = describeLocation(r.filters);
  const read = marketRead(r);
  const weekLabel = `${fmtDate(d.weekStart)} – ${fmtDate(d.weekEnd)}`;
  const subject = `Weekly market report: ${place} (week ending ${fmtDate(d.weekEnd)})`;

  const weekRows: [string, string][] = [
    ["Closed sales", `${fmtInt(d.week.sold_count)}${delta(d.week.sold_count, d.prevWeek.sold_count)}`],
    ["Median price", `${fmtMoney(d.week.median_close_price)}${delta(d.week.median_close_price, d.prevWeek.median_close_price)}`],
    ["Median price / sqft", fmtMoney(d.week.median_price_per_sqft)],
    ["Median days on market", d.week.median_dom === null ? "n/a" : String(d.week.median_dom)],
    ["List-to-close", fmtPct(d.week.list_to_close_pct, false)],
  ];
  const yearRows: [string, string][] = [
    ["Closed sales", `${fmtInt(c.sold_count)}${r.yoy.sales_pct === null ? "" : ` (${fmtPct(r.yoy.sales_pct)} YoY)`}`],
    ["Median price", `${fmtMoney(c.median_close_price)}${r.yoy.median_price_pct === null ? "" : ` (${fmtPct(r.yoy.median_price_pct)} YoY)`}`],
    ["Median price / sqft", fmtMoney(c.median_price_per_sqft)],
    ["Median days on market", c.median_dom === null ? "n/a" : String(c.median_dom)],
    ["List-to-close", fmtPct(c.list_to_close_pct, false)],
    ["Sold at or above list", fmtPct(c.pct_at_or_above_list, false)],
  ];
  if (r.inventory.active_count > 0) {
    yearRows.push(["Active listings", `${fmtInt(r.inventory.active_count)} (~${r.inventory.months_of_supply ?? "n/a"} months of supply)`]);
  }
  const trend = r.trend.filter((p) => !p.partial).slice(-6);
  const sales = d.recentSales.slice(0, MAX_LISTINGS_PER_EMAIL);
  // The data may start later than 12 months ago; say what the window really covers.
  const periodLabel = r.coverage.truncated
    ? `Last ~${Math.round(r.coverage.covered_months)} months (${fmtDate(r.coverage.first_day)} – ${fmtDate(r.window.end)}; the data starts ${fmtDate(r.coverage.data_start)})`
    : `Last ${r.filters.months} months (${fmtDate(r.coverage.first_day)} – ${fmtDate(r.window.end)})`;

  const html = layout({
    title: `${place}: weekly market report`,
    subtitle: `Week of ${weekLabel}`,
    body: [
      paragraph(`${read.label}${read.reasons.length ? `: ${read.reasons.join(", ")}.` : "."}`),
      heading("This week"),
      d.week.sold_count > 0 ? statTable(weekRows) : paragraph("No residential sales closed this week in the data."),
      heading(periodLabel),
      statTable(yearRows),
      trend.length > 1
        ? heading("Monthly median price") +
          dataTable(
            ["Month", "Median", "Change", "Sales"],
            trend.map((p) => [fmtMonth(p.month), fmtMoney(p.median_price), p.mom_change_pct === null ? "" : fmtPct(p.mom_change_pct), fmtInt(p.sales)]),
          )
        : "",
      sales.length
        ? heading("Recent closings") +
          dataTable(
            ["Address", "Closed", "Price", "Beds", "Sqft", "DOM"],
            sales.map((s) => [s.address, fmtDate(s.closeDate), fmtPrice(s.closePrice), s.beds === null ? "" : String(s.beds), s.sqft ? fmtInt(s.sqft) : "", s.dom === null ? "" : String(s.dom)]),
          )
        : "",
    ].join("\n"),
    footer: `${STANDARD_FOOTER} Source: california_sold (residential closed sales); inventory from rets_property.`,
  });

  const text = [
    `${place}: weekly market report`,
    `Week of ${weekLabel}`,
    "",
    `${read.label}${read.reasons.length ? `: ${read.reasons.join(", ")}.` : "."}`,
    "",
    "This week:",
    ...(d.week.sold_count > 0 ? weekRows.map(([k, v]) => `  ${k}: ${v}`) : ["  No residential sales closed this week in the data."]),
    "",
    `${periodLabel}:`,
    ...yearRows.map(([k, v]) => `  ${k}: ${v}`),
    ...(sales.length ? ["", "Recent closings:", ...sales.map((s) => `  ${s.address}: ${fmtPrice(s.closePrice)} on ${fmtDate(s.closeDate)}`)] : []),
    "",
    "Source: california_sold. Market data, not financial advice.",
  ].join("\n");
  return { subject, html, text };
}

// ---------------------------------------------------------------------------
// 2. New listing alert for a saved search
// ---------------------------------------------------------------------------
export function listingAlertEmail(d: { label: string; listings: EmailListing[]; newOnly: boolean }): EmailContent {
  const listings = d.listings.slice(0, MAX_LISTINGS_PER_EMAIL);
  const n = listings.length;
  const subject = `${n} new listing${n === 1 ? "" : "s"}: ${d.label}`;
  const html = layout({
    title: `${n} new listing${n === 1 ? "" : "s"} for your search`,
    subtitle: d.label,
    body: [
      paragraph(
        d.newOnly
          ? "Active listings that match your saved search and that you haven't been sent before."
          : "Active listings that match your saved search, newest on the market first.",
      ),
      ...listings.map((l, i) =>
        card({
          title: `${i + 1}. ${l.L_Address}, ${l.L_City}`,
          lines: [specs(l), dom(l.DaysOnMarket) ?? "", `MLS #${l.L_ListingID}`].filter(Boolean),
          photo: l.photo,
        }),
      ),
    ].join("\n"),
    footer: `${STANDARD_FOOTER} To stop these alerts, tell the assistant to delete this saved search.`,
  });
  const text = [
    `${n} new listing${n === 1 ? "" : "s"} for your search: ${d.label}`,
    "",
    ...listings.map((l, i) => `${i + 1}. ${l.L_Address}, ${l.L_City}\n   ${specs(l)}${l.DaysOnMarket === null ? "" : ` · ${dom(l.DaysOnMarket)}`}`),
  ].join("\n");
  return { subject, html, text };
}

// ---------------------------------------------------------------------------
// 3. Property summary card: address, photos, price, comps
// ---------------------------------------------------------------------------
export function propertySummaryEmail(d: { listing: PropertyDetail; comps: CompCheck; compWindow: string; recentSales: SaleRow[] }): EmailContent {
  const l = d.listing;
  const subject = `Property summary: ${l.L_Address}, ${l.L_City} (${fmtPrice(l.price)})`;
  const facts: [string, string][] = [
    ["Price", fmtPrice(l.price)],
    ["Beds / baths", `${l.beds ?? "?"} / ${l.baths !== null && l.baths !== undefined ? Number(l.baths) : "?"}`],
    ["Living area", l.sqft ? `${fmtInt(l.sqft)} sqft` : "n/a"],
    ["Price / sqft", l.sqft ? fmtMoney(Math.round(Number(l.price) / Number(l.sqft))) : "n/a"],
    ["Type", l.type ? typeLabel(l.type) : "n/a"],
  ];
  if (l.YearBuilt) facts.push(["Year built", String(l.YearBuilt)]);
  if (l.lotSqft) facts.push(["Lot", `${fmtInt(Math.round(Number(l.lotSqft)))} sqft`]);
  if (l.hoaFee) facts.push(["HOA", `${fmtPrice(l.hoaFee)}${l.hoaFrequency ? ` (${l.hoaFrequency})` : ""}`]);
  if (l.DaysOnMarket !== null && l.DaysOnMarket !== undefined) facts.push(["Days on market", String(l.DaysOnMarket)]);
  facts.push(["MLS #", String(l.L_ListingID)]);
  const verdict = compVerdict(d.comps);
  const remarks = l.remarks ? (l.remarks.length > 700 ? `${l.remarks.slice(0, 700).trimEnd()}…` : l.remarks) : null;
  const sales = d.recentSales.slice(0, 5);

  const html = layout({
    title: `${l.L_Address}, ${l.L_City}${l.L_Zip ? ` ${l.L_Zip}` : ""}`,
    subtitle: specs(l),
    body: [
      photoStrip(l.photos),
      statTable(facts),
      heading("Price check against comparable sales"),
      paragraph(`Comparable sales: ${verdict}.`),
      paragraph(`Comps are residential sales in ${l.L_City} within ±20% of this home's size, ${d.compWindow}.`),
      sales.length
        ? dataTable(
            ["Recent sale", "Closed", "Price", "Sqft"],
            sales.map((s) => [s.address, fmtDate(s.closeDate), fmtPrice(s.closePrice), s.sqft ? fmtInt(s.sqft) : ""]),
          )
        : "",
      remarks ? heading("From the listing") + paragraph(remarks) : "",
      l.agent || l.office ? paragraph(`Listed by ${[l.agent, l.office].filter(Boolean).join(", ")}.`) : "",
    ].join("\n"),
    footer: STANDARD_FOOTER,
  });
  const text = [
    `${l.L_Address}, ${l.L_City}`,
    ...facts.map(([k, v]) => `  ${k}: ${v}`),
    "",
    `Comparable sales: ${verdict}.`,
    ...(sales.length ? ["Recent nearby sales:", ...sales.map((s) => `  ${s.address}: ${fmtPrice(s.closePrice)} on ${fmtDate(s.closeDate)}`)] : []),
    ...(l.photos.length ? ["", `${l.photos.length} photo${l.photos.length === 1 ? "" : "s"} included in the email.`] : []),
  ].join("\n");
  return { subject, html, text };
}

// ---------------------------------------------------------------------------
// 4. Personalized recommendation digest (Week 7 results)
// ---------------------------------------------------------------------------
export function recommendationDigestEmail(d: { result: RecommendationResult; compWindow: string; photos?: Record<string, string | null> }): EmailContent {
  const t = d.result.target;
  const recs = d.result.recommendations.slice(0, MAX_LISTINGS_PER_EMAIL);
  const subject = `${recs.length} homes similar to ${t.L_Address}, ${t.L_City}`;
  const html = layout({
    title: `Homes similar to ${t.L_Address}`,
    subtitle: `${t.L_City} · ${specs(t)}`,
    body: [
      paragraph("Ranked by a match score: price, bedrooms, city and size (60 points) plus how similar the listing descriptions are (40 points). Each one is checked against recent comparable sales."),
      ...recs.map(({ listing, score, comps }, i) =>
        card({
          title: `${i + 1}. ${listing.L_Address}, ${listing.L_City}`,
          badge: `match ${Math.round(score.total)}/100`,
          lines: [specs(listing), `Comps: ${compVerdict(comps)}`],
          photo: d.photos?.[String(listing.L_ListingID)] ?? null,
        }),
      ),
      paragraph(`Comps: residential sales in the same city within ±20% of the size, ${d.compWindow}.`),
    ].join("\n"),
    footer: STANDARD_FOOTER,
  });
  const text = [
    `Homes similar to ${t.L_Address}, ${t.L_City} (${specs(t)})`,
    "",
    ...recs.map(({ listing, score, comps }, i) => `${i + 1}. ${listing.L_Address}, ${listing.L_City} · match ${Math.round(score.total)}/100\n   ${specs(listing)}\n   Comps: ${compVerdict(comps)}`),
  ].join("\n");
  return { subject, html, text };
}
