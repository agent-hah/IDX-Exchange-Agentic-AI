/**
 * Week 10 — a whole WhatsApp conversation through onWhatsAppMessage(), against
 * the live database and embeddings (MySQL + Ollama/Gemini, listings and the
 * knowledge index built). Prints the transcript.  npm run test:whatsapp
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeConnection } from "../../src/db/connection.ts";
import { whatsAppIssues } from "../../src/whatsapp/format.ts";
import { HELP_TEXT, onWhatsAppMessage } from "../../src/whatsapp/handler.ts";

after(() => closeConnection());

const user = `it_wa_${Date.now()}`;
const transcript: string[] = [];
after(() => console.log(`\n========== WhatsApp transcript ==========\n${transcript.join("\n\n")}\n`));

async function send(message: string): Promise<string> {
  const reply = await onWhatsAppMessage(message, user);
  transcript.push(`👤 ${message}\n🤖 ${reply.replace(/\n/g, "\n   ")}`);
  assert.deepEqual(whatsAppIssues(reply), [], `reply to "${message}" isn't WhatsApp-safe`);
  return reply;
}

test("greeting → help menu", async () => {
  assert.equal(await send("hi"), HELP_TEXT);
});

test("multi-turn search: city → budget → bedrooms → listing cards", async () => {
  assert.match(await send("Find homes in Irvine"), /budget/i);
  assert.match(await send("Under $1.5M"), /bedrooms/i);
  const cards = await send("3 bedrooms");
  assert.match(cards, /🏠 1\. \*.+, Irvine\*\n💰 \$[\d,]+ \| 🛏 \dbd\//, "handbook card layout");
  assert.match(cards, /📅 \d+ days on market/);
});

test("recommendations for one of those listings", async () => {
  const r = await send("more like #2");
  assert.match(r, /Listings similar to/);
  assert.match(r, /match \d+\/100/);
});

test("market question", async () => {
  const r = await send("Is now a good time to buy in Irvine?");
  assert.match(r, /Irvine/);
  assert.match(r, /Median price/i);
});

test("knowledge question (tables from the docs arrive as bullets)", async () => {
  const r = await send("What columns are in california_sold?");
  assert.match(r, /ClosePrice/);
  assert.match(r, /^• \*/m, "table rows became bullets");
});

test("the handbook's mixed request in one message", async () => {
  const r = await send("Find me affordable homes in Pasadena and tell me whether prices are rising.");
  assert.match(r, /📈 \*Market\*/);
  assert.match(r, /Pasadena/);
});

test("start over", async () => {
  assert.match(await send("start over"), /Starting fresh/);
  assert.match(await send("Find homes in Pasadena"), /budget/i, "the old Irvine filters are gone");
});
