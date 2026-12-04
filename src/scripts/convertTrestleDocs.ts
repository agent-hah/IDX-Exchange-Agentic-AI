/**
 * Week 8 — turns Trestle's Property field documentation (HTML) into a
 * Markdown knowledge document, one heading per field.
 *
 *   curl -sSL -o knowledge/raw/trestle_property.html \
 *     https://api.cotality.com/trestle/Documentation/MetaData/Resource/Property
 *   npm run convert:trestle
 *
 * Writes knowledge/generated/trestle_property_fields.md (git-ignored, like
 * the raw download: run these two steps after cloning). Fields whose
 * description just repeats the field name (no real definition) are skipped.
 * Fields that are also columns in our tables (per knowledge/schema_reference.md) are marked,
 * so "what does ClosePrice mean?" finds both the definition and the table.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const SOURCE_URL = "https://api.cotality.com/trestle/Documentation/MetaData/Resource/Property";
const input = process.argv[2] ?? "knowledge/raw/trestle_property.html";
const output = process.argv[3] ?? "knowledge/generated/trestle_property_fields.md";

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

export interface TrestleField {
  name: string;
  type: string;
  size: string;
  description: string;
}

/** Rows of the first table on the page (Field | Type | Size | Description). */
export function parseTrestleFields(html: string): TrestleField[] {
  const table = html.match(/<table[\s\S]*?<\/table>/i)?.[0];
  if (!table || !/<th>\s*Field\s*<\/th>/i.test(table)) throw new Error("Couldn't find the Field/Type/Size/Description table");
  const fields: TrestleField[] = [];
  for (const row of table.match(/<tr>[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => decode(m[1]!));
    if (cells.length !== 4) continue; // header row
    const [name, type, size, description] = cells as [string, string, string, string];
    fields.push({ name, type, size, description });
  }
  return fields;
}

/** Column name → tables it appears in, from the schema reference's tables. */
function ourColumns(): Map<string, string[]> {
  const map = new Map<string, string[]>();
  let table = "";
  for (const line of readFileSync("knowledge/schema_reference.md", "utf8").split("\n")) {
    const h = line.match(/^##\s+(rets_property|california_sold)\b/);
    if (h) table = h[1]!;
    const col = line.match(/^\|\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|/)?.[1];
    if (table && col && col !== "Column") map.set(col, [...(map.get(col) ?? []), table]);
  }
  return map;
}

function main() {
  const fields = parseTrestleFields(readFileSync(input, "utf8"));
  const described = fields.filter((f) => f.description && f.description !== f.name);
  const ours = ourColumns();
  const parts = [
    "---",
    "title: Trestle Property Field Definitions (RESO)",
    `source: Cotality Trestle metadata documentation, Property resource (${SOURCE_URL}); RESO Data Dictionary field definitions.`,
    "---",
    "",
    "# Trestle Property Field Definitions (RESO)",
    "",
    "Definitions of the RESO-standard fields in Trestle's Property resource. california_sold uses these names for almost all of its columns; rets_property uses them for some columns (YearBuilt, AssociationFee, PoolPrivateYN, StandardStatus, …) and IDX legacy names (L_SystemPrice, L_Keyword2, …) for its core search fields.",
  ];
  for (const f of described) {
    const typeLine = [`Type: ${f.type}`, f.size ? `size ${f.size}` : null].filter(Boolean).join(", ");
    const inOurs = ours.get(f.name);
    parts.push(
      "",
      `## ${f.name}`,
      "",
      `${f.description}`,
      "",
      `${typeLine}.${inOurs ? ` Also a column in ${inOurs.join(" and ")}.` : ""}`,
    );
  }
  mkdirSync(output.replace(/\/[^/]+$/, ""), { recursive: true });
  writeFileSync(output, parts.join("\n") + "\n");
  console.log(`wrote ${output}: ${described.length} fields with definitions (${fields.length - described.length} without a definition skipped)`);
}

main();
