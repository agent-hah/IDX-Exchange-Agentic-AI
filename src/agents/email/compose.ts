import { query } from "../../db/connection.ts";
import { activeListingWhere } from "../../db/listingFilters.ts";
import { fmtDate } from "../../utils/format.ts";
import { describeFilters } from "../propertySearch/agent.ts";
import type { PropertyFilters } from "../propertySearch/parser.ts";
import {
  addDays,
  getAnchorDate,
  getMarketReport,
  getMarketSummary,
  shiftMonths,
  type MarketFilters,
} from "../marketStats/queries.ts";
import { recommendationAgent, type RecommendHints, type RecommendationResult } from "../recommendation/agent.ts";
import { validateWithComps } from "../recommendation/queries.ts";
import { parsePhotoUrls } from "./html.ts";
import type { SavedSearch, SavedSearchStore } from "./store.ts";
import {
  listingAlertEmail,
  marketReportEmail,
  propertySummaryEmail,
  recommendationDigestEmail,
  type EmailListing,
  type PropertyDetail,
  type SaleRow,
} from "./templates.ts";
import type { EmailContent } from "./types.ts";

/**
 * Week 11 — gather the data for each email from MySQL, then fill a template.
 * Every query is capped at 50 rows (handbook safety rule); emails show at most 10.
 */

export type Composed = { ok: true; content: EmailContent; listingIds?: string[]; savedSearchId?: number } | { ok: false; reason: string };

const ROW_CAP = 50;

async function recentSales(city: string, start: string, end: string, limit = 10, sqftRange?: [number, number]): Promise<SaleRow[]> {
  const cap = Math.max(1, Math.min(ROW_CAP, Math.floor(limit)));
  const params: (string | number)[] = [city, start, end];
  let size = "";
  if (sqftRange) {
    size = " AND LivingArea BETWEEN ? AND ?";
    params.push(sqftRange[0], sqftRange[1]);
  }
  const rows = await query<{ address: string; closeDate: string; closePrice: unknown; beds: unknown; sqft: unknown; dom: unknown }>(
    `SELECT UnparsedAddress AS address, CloseDate AS closeDate, ClosePrice AS closePrice,
            BedroomsTotal AS beds, LivingArea AS sqft, DaysOnMarket AS dom
       FROM california_sold
      WHERE City = ? AND PropertyType = 'Residential' AND ClosePrice > 0
        AND CloseDate > ? AND CloseDate <= ?${size}
      ORDER BY CloseDate DESC, ClosePrice DESC
      LIMIT ${cap}`,
    params,
  );
  const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  return rows.map((r) => ({
    address: String(r.address ?? ""),
    closeDate: String(r.closeDate).slice(0, 10),
    closePrice: Number(r.closePrice),
    beds: n(r.beds),
    sqft: n(r.sqft),
    dom: n(r.dom),
  }));
}

// ---------------------------------------------------------------------------
// Weekly market report
// ---------------------------------------------------------------------------
export async function composeMarketReport(f: Pick<MarketFilters, "city" | "zip" | "subType">): Promise<Composed> {
  if (!f.city && !f.zip) return { ok: false, reason: "Which city should the market report cover?" };
  const filters: MarketFilters = { city: f.city ?? null, zip: f.zip ?? null, subType: f.subType ?? null, months: 12 };
  const end = await getAnchorDate();
  const weekStart = addDays(end, -7); // windows are (start, end]
  const [report, week, prevWeek, sales] = await Promise.all([
    getMarketReport(filters),
    getMarketSummary(filters, weekStart, end),
    getMarketSummary(filters, addDays(end, -14), weekStart),
    filters.city ? recentSales(filters.city, weekStart, end, 10) : Promise.resolve([]),
  ]);
  if (report.current.sold_count === 0) {
    return { ok: false, reason: `There are no closed sales for ${filters.city ?? filters.zip} in the data, so there's nothing to report.` };
  }
  return {
    ok: true,
    content: marketReportEmail({ report, week, prevWeek, weekStart: addDays(weekStart, 1), weekEnd: end, recentSales: sales }),
  };
}

// ---------------------------------------------------------------------------
// New listing alert for a saved search
// ---------------------------------------------------------------------------
interface AlertRow extends EmailListing {
  L_Photos: unknown;
}

export async function composeListingAlert(saved: SavedSearch): Promise<Composed> {
  const { where, params } = activeListingWhere(saved.filters);
  const rows = await query<AlertRow>(
    `SELECT L_ListingID, L_Address, L_City, L_SystemPrice AS price, L_Keyword2 AS beds, LM_Dec_3 AS baths,
            LM_Int2_3 AS sqft, L_Type_ AS type, DaysOnMarket, L_Photos
       FROM rets_property
      WHERE ${where}
      ORDER BY DaysOnMarket ASC, L_SystemPrice ASC
      LIMIT ${ROW_CAP}`,
    params,
  );
  const seen = new Set(saved.sentListingIds);
  const fresh = rows.filter((r) => !seen.has(String(r.L_ListingID))).slice(0, 10);
  if (fresh.length === 0) {
    return { ok: false, reason: `No new listings match "${saved.label}" since the last alert.` };
  }
  const listings: EmailListing[] = fresh.map(({ L_Photos, ...l }) => ({ ...l, photo: parsePhotoUrls(L_Photos, 1)[0] ?? null }));
  return {
    ok: true,
    content: listingAlertEmail({ label: saved.label, listings, newOnly: seen.size > 0 }),
    listingIds: listings.map((l) => String(l.L_ListingID)),
    savedSearchId: saved.id,
  };
}

/** Save the conversation's search under a readable label, for alerts. */
export async function saveSearch(store: SavedSearchStore, recipient: string, filters: Partial<PropertyFilters>): Promise<SavedSearch | null> {
  const clean: Partial<PropertyFilters> = {};
  for (const k of ["city", "maxPrice", "beds", "baths", "sqft", "type", "types", "pool", "hasView"] as const) {
    const v = filters[k];
    if (v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0)) (clean as Record<string, unknown>)[k] = v;
  }
  if (!clean.city) return null; // an alert needs at least a city
  return store.save(recipient, describeFilters(clean) || clean.city, clean);
}

// ---------------------------------------------------------------------------
// Property summary card
// ---------------------------------------------------------------------------
export async function composePropertySummary(listingId: string): Promise<Composed> {
  const rows = await query<Record<string, unknown>>(
    `SELECT L_ListingID, L_Address, L_City, L_Zip, L_SystemPrice AS price, L_Keyword2 AS beds, LM_Dec_3 AS baths,
            LM_Int2_3 AS sqft, L_Type_ AS type, DaysOnMarket, YearBuilt, L_Remarks AS remarks,
            LotSizeSquareFeet AS lotSqft, AssociationFee AS hoaFee, AssociationFeeFrequency AS hoaFrequency,
            ListAgentFullName, LA1_UserFirstName, LA1_UserLastName, LO1_OrganizationName AS office, L_Photos
       FROM rets_property WHERE L_ListingID = ? LIMIT 1`,
    [listingId],
  );
  const r = rows[0];
  if (!r) return { ok: false, reason: "I couldn't find that listing." };
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  const agent = (r.ListAgentFullName as string) || [r.LA1_UserFirstName, r.LA1_UserLastName].filter(Boolean).join(" ") || null;
  const listing: PropertyDetail = {
    L_ListingID: String(r.L_ListingID),
    L_Address: String(r.L_Address ?? ""),
    L_City: String(r.L_City ?? ""),
    L_Zip: (r.L_Zip as string) ?? null,
    price: Number(r.price),
    beds: num(r.beds),
    baths: num(r.baths),
    sqft: num(r.sqft),
    type: (r.type as string) ?? null,
    DaysOnMarket: num(r.DaysOnMarket),
    YearBuilt: num(r.YearBuilt),
    remarks: (r.remarks as string) ?? null,
    lotSqft: num(r.lotSqft),
    hoaFee: num(r.hoaFee),
    hoaFrequency: (r.hoaFrequency as string) ?? null,
    agent,
    office: (r.office as string) ?? null,
    photos: parsePhotoUrls(r.L_Photos, 3),
  };
  const end = await getAnchorDate();
  const start = shiftMonths(end, -6);
  const [comps, sales] = await Promise.all([
    validateWithComps(listing.L_City, listing.sqft, listing.price),
    listing.sqft ? recentSales(listing.L_City, start, end, 5, [listing.sqft * 0.8, listing.sqft * 1.2]) : Promise.resolve([]),
  ]);
  return { ok: true, content: propertySummaryEmail({ listing, comps, compWindow: `6 months ending ${fmtDate(end)}`, recentSales: sales }) };
}

// ---------------------------------------------------------------------------
// Recommendation digest
// ---------------------------------------------------------------------------
export async function composeRecommendationDigest(message: string, userId: string, hints: RecommendHints): Promise<Composed> {
  const res = await recommendationAgent(message, userId, hints);
  if (res.status !== "success" || !res.data) return { ok: false, reason: res.response };
  const result: RecommendationResult = res.data;
  const ids = result.recommendations.map((r) => String(r.listing.L_ListingID));
  const photos: Record<string, string | null> = {};
  if (ids.length) {
    const rows = await query<{ L_ListingID: string; L_Photos: unknown }>(
      `SELECT L_ListingID, L_Photos FROM rets_property WHERE L_ListingID IN (${ids.map(() => "?").join(", ")}) LIMIT ${ROW_CAP}`,
      ids,
    );
    for (const row of rows) photos[String(row.L_ListingID)] = parsePhotoUrls(row.L_Photos, 1)[0] ?? null;
  }
  return {
    ok: true,
    content: recommendationDigestEmail({ result, compWindow: `6 months ending ${fmtDate(result.compWindow.end)}`, photos }),
  };
}
