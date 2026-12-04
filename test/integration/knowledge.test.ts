import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeConnection } from "../../src/db/connection.ts";
import { knowledgeAgent } from "../../src/agents/knowledge/agent.ts";
import { route } from "../../src/index.ts";

// Needs MySQL, GEMINI_API_KEY and the knowledge index (npm run index:knowledge).
after(() => closeConnection());

const top = async (q: string) => {
  const r = await knowledgeAgent(q);
  assert.equal(r.status, "success", r.response);
  const sections = r.data!.sections;
  console.log(`\n${q}\n` + sections.map((s) => `  ${s.score}  ${s.heading}`).join("\n"));
  return sections;
};

test("handbook Q1: 'What does DOM mean?' retrieves the DOM definition", async () => {
  const sections = await top("What does DOM mean?");
  assert.ok(sections.slice(0, 2).some((s) => /Days on Market \(DOM\)/.test(s.heading)), "DOM definition in the top 2");
});

test("handbook Q2: 'What columns are in california_sold?' retrieves a full column list", async () => {
  const sections = await top("What columns are in california_sold?");
  const text = sections.map((s) => s.text).join("\n");
  for (const col of ["ListingKey", "ClosePrice", "CloseDate", "DaysOnMarket", "LivingArea", "PurchaseContractDate"]) {
    assert.ok(text.includes(col), `${col} is in the retrieved context`);
  }
});

test("handbook Q3: 'What is a list-to-close ratio?' retrieves its definition", async () => {
  const sections = await top("What is a list-to-close ratio?");
  assert.ok(sections.slice(0, 2).some((s) => /List-to-Close Ratio/.test(s.heading)), "definition in the top 2");
});

test("a legacy rets_property field name is explained by the schema reference", async () => {
  const sections = await top("What is LM_Int2_3?");
  assert.ok(sections.some((s) => s.text.includes("LM_Int2_3") && /square f(ee|oo)t/i.test(s.text)));
});

test("results are sorted by score and cite a source", async () => {
  const sections = await top("What is escrow?");
  assert.ok(sections.every((s, i) => i === 0 || sections[i - 1]!.score >= s.score));
  assert.ok(sections.every((s) => s.source.length > 0 && s.docTitle.length > 0));
});

test("router sends definition questions to the knowledge agent, market questions elsewhere", async () => {
  assert.equal((await route("What does DOM mean?", "it_rag_1")).intent, "knowledge");
  assert.equal((await route("What is the median days on market in Irvine?", "it_rag_2")).intent, "market_stats");
});
