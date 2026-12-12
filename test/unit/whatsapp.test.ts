import assert from "node:assert/strict";
import test from "node:test";
import { getSession, updateSession } from "../../src/memory/session.ts";
import type { AgentResult } from "../../src/types.ts";
import { fitForWhatsApp, formatForWhatsApp, forOpenClawMarkdown, listingCard, WHATSAPP_MAX_CHARS, whatsAppIssues } from "../../src/whatsapp/format.ts";
import { ERROR_TEXT, HELP_TEXT, handleWhatsAppMessage, onWhatsAppMessage } from "../../src/whatsapp/handler.ts";

const assertWhatsAppSafe = (text: string) => assert.deepEqual(whatsAppIssues(text), [], text);

test("formatForWhatsApp: tables become bullets, headings and **bold** become *bold*", () => {
  const md = [
    "## california_sold columns",
    "",
    "| Column | Type | Description |",
    "|---|---|---|",
    "| ListingKey | BIGINT | Unique listing identifier |",
    "| ClosePrice | DOUBLE | Final sale price |",
    "",
    "**Note:** see [the docs](https://example.com/x).",
    "---",
    "end",
  ].join("\n");
  const out = formatForWhatsApp(md);
  assert.equal(
    out,
    [
      "*california_sold columns*",
      "",
      "• *ListingKey*: BIGINT · Unique listing identifier",
      "• *ClosePrice*: DOUBLE · Final sale price",
      "",
      "*Note:* see the docs (https://example.com/x).",
      "",
      "end",
    ].join("\n"),
  );
  assertWhatsAppSafe(out);
});

test("whatsAppIssues flags what WhatsApp can't render", () => {
  assert.deepEqual(whatsAppIssues("| a | b |\n## H\n**x** [l](https://a.b)\n---"), [
    "Markdown table row",
    "Markdown heading",
    "**double-asterisk** bold",
    "[text](url) link",
    "--- rule",
  ]);
  assert.deepEqual(whatsAppIssues("*fine* _also fine_"), []);
});

test("forOpenClawMarkdown: WhatsApp *bold* → Markdown **bold**, so OpenClaw's conversion keeps it bold", () => {
  assert.equal(
    forOpenClawMarkdown("🏠 1. *44 Fallbrook, Irvine*\n💰 $735,000 | 🛏 3bd/2ba\n_italic stays_ · `code` · 2 * 3 * 4"),
    "🏠 1. **44 Fallbrook, Irvine**\n💰 $735,000 | 🛏 3bd/2ba\n_italic stays_ · `code` · 2 * 3 * 4",
  );
  assert.equal(forOpenClawMarkdown("• *ClosePrice*: DOUBLE"), "• **ClosePrice**: DOUBLE");
  assert.equal(forOpenClawMarkdown("already **bold**"), "already **bold**");
});

test("formatForWhatsApp leaves WhatsApp formatting alone", () => {
  const wa = "📊 *Pasadena — Market Snapshot*\n_Residential closed sales_\n🏷 Sales: 565 closed · `code`";
  assert.equal(formatForWhatsApp(wa), wa);
});

test("fitForWhatsApp cuts long replies at a paragraph break and says so", () => {
  const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} `.repeat(8).trim()).join("\n\n");
  const out = fitForWhatsApp(long);
  assert.ok(out.length <= WHATSAPP_MAX_CHARS);
  assert.match(out, /shortened to fit WhatsApp/);
  assert.match(out, /Paragraph \d+\n\n_\(shortened/, "cut between paragraphs");
  assert.equal(fitForWhatsApp("short"), "short");
});

test("fitForWhatsApp cuts a long bullet list (no blank lines) at a line break, never mid-bullet", () => {
  const bullets = Array.from({ length: 120 }, (_, i) => `• *Field${i}*: VARCHAR · Some description of field number ${i}`).join("\n");
  const out = fitForWhatsApp(bullets);
  assert.ok(out.length <= WHATSAPP_MAX_CHARS);
  const kept = out.split("\n\n_(shortened")[0]!.split("\n");
  assert.match(kept.at(-1)!, /^• \*Field\d+\*: VARCHAR · Some description of field number \d+$/, "last line is whole");
});

test("listingCard: the handbook's card layout", () => {
  const card = listingCard(
    { L_Address: "44 Fallbrook", L_City: "Irvine", price: 735000, beds: 3, baths: 2, sqft: 1084, type: "Condominium", DaysOnMarket: 12, PhotoCount: 35 },
    2,
  );
  assert.equal(card, "🏠 2. *44 Fallbrook, Irvine*\n💰 $735,000 | 🛏 3bd/2ba | 📐 1,084 sqft | Condo\n📅 12 days on market · 📸 35 photos");
  const sparse = listingCard({ L_Address: "1 A St", L_City: "X", price: 500000, beds: null, sqft: null, DaysOnMarket: null });
  assert.equal(sparse, "🏠 *1 A St, X*\n💰 $500,000 | 🛏 ?bd/?ba");
  assert.match(listingCard({ L_Address: "2 B St", L_City: "Y", price: 1, DaysOnMarket: 1 }), /📅 1 day on market$/);
});

// ---------------------------------------------------------------------------
// The handler, with a fake orchestrator (no database)
// ---------------------------------------------------------------------------
const reply = (r: Partial<AgentResult>) => async () => ({ status: "success", intent: "knowledge", response: "", ...r }) as AgentResult;

test("greetings and 'help' get the menu without calling the agents", async () => {
  let called = false;
  const run = async () => ((called = true), { status: "success", intent: "knowledge", response: "x" }) as AgentResult;
  for (const msg of ["hi", "Hello!", "help", "menu", "what can you do?", "  "]) {
    assert.equal(await onWhatsAppMessage(msg, "u1", run), HELP_TEXT, msg);
  }
  assert.equal(called, false);
  assertWhatsAppSafe(HELP_TEXT);
});

test("'start over' clears the search session", async () => {
  updateSession("u2", { city: "Irvine", maxPrice: 1_500_000 });
  const r = await handleWhatsAppMessage("start over", "u2", reply({}));
  assert.equal(r.status, "needs_input");
  assert.match(r.response, /Starting fresh/);
  assert.equal(getSession("u2").city, undefined);
});

test("agent replies are made WhatsApp-safe; status and data pass through", async () => {
  const r = await handleWhatsAppMessage(
    "What columns are in california_sold?",
    "u3",
    reply({ response: "| Column | Type |\n|---|---|\n| ClosePrice | DOUBLE |", data: { n: 1 } }),
  );
  assert.equal(r.response, "• *ClosePrice*: DOUBLE");
  assert.equal(r.status, "success");
  assert.deepEqual(r.data, { n: 1 });
});

test("an exception becomes a friendly reply, not a crash", async () => {
  const original = console.error;
  console.error = () => {};
  try {
    const r = await handleWhatsAppMessage("Find homes in Irvine", "u4", async () => {
      throw new Error("MySQL down");
    });
    assert.deepEqual(r, { status: "error", intent: "mixed", response: ERROR_TEXT });
  } finally {
    console.error = original;
  }
});

test("an empty agent reply becomes 'No results found.'", async () => {
  assert.equal(await onWhatsAppMessage("Find homes in Irvine", "u5", reply({ response: "" })), "No results found.");
});
