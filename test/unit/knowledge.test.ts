import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CHUNK_SIZE,
  chunkDocument,
  chunkText,
  packLines,
  splitSections,
} from "../../src/agents/knowledge/chunker.ts";
import { isKnowledgeQuestion } from "../../src/agents/knowledge/intent.ts";
import { exactTerms, keywordBoost } from "../../src/agents/knowledge/retrieve.ts";
import { formatKnowledge } from "../../src/agents/knowledge/agent.ts";
import { loadKnowledgeDocs, parseFrontmatter, toKnowledgeDoc } from "../../src/agents/knowledge/sources.ts";
import { isMarketQuestion } from "../../src/agents/marketStats/parser.ts";

const repoRoot = new URL("../../", import.meta.url).pathname;

test("chunkText: the handbook's 600/100 character chunker", () => {
  assert.deepEqual(chunkText("a".repeat(1300)).map((c) => c.length), [600, 600, 300]);
  assert.deepEqual(chunkText("short"), ["short"]);
  const [a, b] = chunkText("x".repeat(500) + "y".repeat(500));
  assert.equal(a!.slice(-100), b!.slice(0, 100), "consecutive chunks overlap by 100 characters");
});

test("splitSections: one section per heading, with the heading path (minus the doc title)", () => {
  const md = "# Doc\nintro\n## A\ntext a\n### A1\ntext a1\n## B\ntext b\n";
  assert.deepEqual(splitSections(md), [
    { heading: "", text: "intro" },
    { heading: "A", text: "text a" },
    { heading: "A › A1", text: "text a1" },
    { heading: "B", text: "text b" },
  ]);
});

test("packLines: whole lines, ~600 chars, table header repeated in every table chunk", () => {
  const rows = Array.from({ length: 40 }, (_, i) => `| Field${i} | VARCHAR | Description of field number ${i} |`);
  const text = ["Intro line.", "", "| Column | Type | Description |", "|---|---|---|", ...rows].join("\n");
  const chunks = packLines(text);
  assert.ok(chunks.length > 2);
  for (const c of chunks) {
    assert.ok(c.length <= CHUNK_SIZE + 120, `chunk of ${c.length} chars`);
    for (const line of c.split("\n")) assert.ok(!line.startsWith("|") || line.endsWith("|"), "no table row is cut in half");
  }
  for (const c of chunks.slice(1)) assert.ok(c.startsWith("| Column | Type | Description |\n|---|---|---|"), "header repeated");
  for (const r of rows) assert.ok(chunks.some((c) => c.includes(r)), "every row lands in some chunk");
});

test("schema reference: every california_sold column is in the retrieved section text", () => {
  const raw = readFileSync(new URL("../../knowledge/schema_reference.md", import.meta.url), "utf8");
  const doc = toKnowledgeDoc("knowledge/schema_reference.md", raw);
  const sold = chunkDocument(doc).filter((c) => c.heading.includes("california_sold — Sold Transactions"));
  assert.ok(sold.length > 1, "the table spans several chunks");
  for (const col of ["ListingKey", "ClosePrice", "DaysOnMarket", "LivingArea", "PurchaseContractDate"]) {
    assert.ok(sold.every((c) => c.sectionText.includes(`| ${col} |`)), `${col} in every chunk's section`);
  }
});

test("frontmatter gives title and source; otherwise the first heading is the title", () => {
  const { meta, body } = parseFrontmatter("---\ntitle: T\nsource: S\n---\n# H\nx");
  assert.deepEqual(meta, { title: "T", source: "S" });
  assert.equal(body, "# H\nx");
  const report = toKnowledgeDoc("docs/market_reports/irvine.md", "# Irvine Residential Market Summary\n\nbody");
  assert.equal(report.title, "Irvine Residential Market Summary");
  assert.match(report.source, /Week 5 market summary/);
});

test("the repo's knowledge documents load (glossary + schema reference)", () => {
  const docs = loadKnowledgeDocs(repoRoot);
  const ids = docs.map((d) => d.id);
  assert.ok(ids.includes("knowledge/glossary.md"));
  assert.ok(ids.includes("knowledge/schema_reference.md"));
  assert.ok(ids.every((id) => !id.startsWith("knowledge/raw/")), "raw downloads are skipped");
  const glossary = docs.find((d) => d.id === "knowledge/glossary.md")!;
  const headings = chunkDocument(glossary).map((c) => c.heading);
  assert.ok(headings.some((h) => h.endsWith("Days on Market (DOM)")));
  assert.ok(headings.some((h) => h.includes("List-to-Close Ratio")));
});

test("exactTerms finds identifiers and acronyms", () => {
  assert.deepEqual(exactTerms("What does DOM mean?"), ["DOM"]);
  assert.deepEqual(exactTerms("What columns are in california_sold?"), ["california_sold"]);
  assert.deepEqual(exactTerms("what is L_SystemPrice vs DaysOnMarket"), ["L_SystemPrice", "DaysOnMarket"]);
  assert.deepEqual(exactTerms("What is a list-to-close ratio?"), []);
  assert.deepEqual(exactTerms("how do HOAs work"), ["HOA"]);
});

test("keywordBoost: topic in question, exact terms in heading or text; acronyms case-sensitive", () => {
  const dom = { heading: "Glossary › Market timing › Days on Market (DOM)", chunkText: "The number of days…" };
  assert.equal(keywordBoost("What does DOM mean?", dom), 0.15);
  assert.equal(keywordBoost("what does days on market mean", dom), 0.15, "topic match, parenthetical ignored");
  assert.equal(keywordBoost("What does DOM mean?", { heading: "Irvine › Key metrics", chunkText: "| Median days on market (DOM) | 23 |" }), 0.05);
  assert.equal(keywordBoost("What does DOM mean?", { heading: "x", chunkText: "the domain of dominant homes" }), 0);
  const ratio = { heading: "Glossary › Negotiation ratios › List-to-Close Ratio (Sale-to-List Ratio)", chunkText: "…" };
  assert.equal(keywordBoost("What is a list-to-close ratio?", ratio), 0.15);
  const sold = { heading: "Schema › california_sold — Sold Transactions", chunkText: "" };
  assert.equal(keywordBoost("What columns are in california_sold?", sold), 0.15);
  assert.ok(keywordBoost("DOM and HOA and APN in california_sold", { heading: "DOM HOA APN california_sold", chunkText: "" }) <= 0.3, "capped");
});

const KNOWLEDGE: [string, boolean][] = [
  ["What does DOM mean?", true],
  ["What columns are in california_sold?", true],
  ["What is a list-to-close ratio?", true],
  ["what's a cap rate", true],
  ["Define escrow", true],
  ["What does LM_Int2_3 mean?", true],
  ["what fields are in the rets_property table", true],
  ["What does HOA stand for?", true],
  ["What is the median price in Irvine?", false],
  ["Is now a good time to buy in San Diego?", false],
  ["What is a good price for a condo in Pasadena?", false],
  ["Find 3 bedroom homes in Irvine under $1.5M", false],
  ["more like #2", false],
  ["charming craftsman with mountain views and character", false],
];
for (const [q, expected] of KNOWLEDGE) {
  test(`isKnowledgeQuestion=${expected}: ${q}`, () => assert.equal(isKnowledgeQuestion(q), expected));
}

test("definition questions that mention market words still go to the knowledge agent", () => {
  // The market parser sees "DOM" / "list-to-close", which is why route() checks knowledge first.
  assert.ok(isMarketQuestion("What does DOM mean?"));
  assert.ok(isKnowledgeQuestion("What does DOM mean?"));
});

test("formatKnowledge numbers passages and lists each source once", () => {
  const text = formatKnowledge([
    { docTitle: "Glossary", source: "written for this project", heading: "Glossary › Days on Market (DOM)", text: "Days listed before an offer.", score: 0.8 },
    { docTitle: "Glossary", source: "written for this project", heading: "Glossary › Cumulative Days on Market (CDOM)", text: "Across relistings.", score: 0.6 },
  ]);
  assert.match(text, /\[1\] \*Glossary › Days on Market \(DOM\)\*\nDays listed before an offer\./);
  assert.match(text, /\[2\] \*Glossary › Cumulative/);
  assert.equal(text.match(/• Glossary: written for this project/g)?.length, 1);
});
