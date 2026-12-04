import assert from "node:assert/strict";
import test from "node:test";
import { MAX_TASKS, classify, planTasks, splitClauses } from "../../src/orchestrator/plan.ts";
import {
  type AgentFn,
  cityIn,
  combineResults,
  combinedStatus,
  orchestrate,
} from "../../src/orchestrator/orchestrate.ts";
import type { TaskIntent } from "../../src/orchestrator/plan.ts";
import type { AgentResult } from "../../src/types.ts";

const HANDBOOK = "Find me affordable homes in Pasadena and tell me whether prices are rising.";
const plan = (q: string) => planTasks(q).map((t) => [t.intent, t.text]);

test("splitClauses: sentence breaks and 'and/also' before a new request, not inside one", () => {
  assert.deepEqual(splitClauses(HANDBOOK), ["Find me affordable homes in Pasadena", "tell me whether prices are rising."]);
  assert.deepEqual(splitClauses("3 bedroom homes in Irvine with a pool and a view"), ["3 bedroom homes in Irvine with a pool and a view"]);
  assert.deepEqual(splitClauses("Is now a good time to buy in San Diego? What about condos?"), [
    "Is now a good time to buy in San Diego?",
    "What about condos?",
  ]);
});

test("handbook example → property search + market stats, each with its own clause", () => {
  assert.deepEqual(plan(HANDBOOK), [
    ["property_search", "Find me affordable homes in Pasadena"],
    ["market_stats", "tell me whether prices are rising."],
  ]);
});

const MIXED: [string, string[]][] = [
  ["Find condos in Irvine under 1M and what's the median price there?", ["property_search", "market_stats"]],
  ["Show me homes in Irvine, and is it a buyer's market?", ["property_search", "market_stats"]],
  ["What does HOA mean? Also find condos in Irvine under $800K", ["knowledge", "property_search"]],
  ["Find charming craftsman homes with mountain views in Pasadena and how are prices trending there?", ["semantic_search", "market_stats"]],
];
for (const [q, intents] of MIXED) {
  test(`mixed: ${q}`, () => assert.deepEqual(planTasks(q).map((t) => t.intent), intents));
}

// Single requests route exactly as the old keyword router did.
const SINGLE: [string, TaskIntent][] = [
  ["What does DOM mean?", "knowledge"],
  ["What columns are in california_sold?", "knowledge"],
  ["Are prices rising in Irvine?", "market_stats"],
  ["Is now a good time to buy in San Diego?", "market_stats"],
  ["more like #2", "recommendation"],
  ["charming craftsman with mountain views and character", "semantic_search"],
  ["Find homes in Irvine", "property_search"],
  ["3 bedroom homes in Irvine under $1.5M with a pool and a view", "property_search"],
  ["Under 1.2M", "property_search"], // a follow-up answer in a search conversation
];
for (const [q, intent] of SINGLE) {
  test(`single: ${q} → ${intent}`, () => assert.deepEqual(plan(q), [[intent, q]]));
}

test("a clause with no signal continues the request around it", () => {
  assert.deepEqual(plan("Is now a good time to buy in San Diego? What about condos?"), [
    ["market_stats", "Is now a good time to buy in San Diego? What about condos?"],
  ]);
  assert.deepEqual(plan("Is now a good time to buy in San Diego? Thanks!"), [
    ["market_stats", "Is now a good time to buy in San Diego? Thanks!"],
  ]);
  assert.deepEqual(plan("Hi there. What does DOM mean?"), [["knowledge", "Hi there. What does DOM mean?"]]);
  assert.equal(classify("Thanks!"), null);
});

test(`at most ${MAX_TASKS} agents per message`, () => {
  const tasks = planTasks("Find homes in Irvine and show me similar to #2 and what is a cap rate and how's the market");
  assert.equal(tasks.length, MAX_TASKS);
});

test("cityIn finds the city with either parser", () => {
  assert.equal(cityIn(HANDBOOK), "Pasadena");
  assert.equal(cityIn("tell me whether prices are rising"), undefined);
});

// ---------------------------------------------------------------------------
// orchestrate() with fake agents: no database needed
// ---------------------------------------------------------------------------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeAgents(overrides: Partial<Record<TaskIntent, AgentFn>> = {}) {
  const calls: { intent: TaskIntent; text: string; city?: string }[] = [];
  const make =
    (intent: TaskIntent): AgentFn =>
    async (text, _userId, shared) => {
      calls.push({ intent, text, ...(shared.city ? { city: shared.city } : {}) });
      await sleep(100);
      return { status: "success", intent, response: `${intent} reply`, data: { text } };
    };
  const agents = {
    property_search: make("property_search"),
    market_stats: make("market_stats"),
    semantic_search: make("semantic_search"),
    recommendation: make("recommendation"),
    knowledge: make("knowledge"),
    ...overrides,
  } as Record<TaskIntent, AgentFn>;
  return { agents, calls };
}

test("mixed message: agents run in parallel and the replies are merged", async () => {
  const { agents, calls } = fakeAgents();
  const started = Date.now();
  const r = (await orchestrate(HANDBOOK, "u1", agents)) as AgentResult<any>;
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 190, `two 100 ms agents took ${elapsed} ms, so they ran in parallel`);
  assert.equal(r.intent, "mixed");
  assert.equal(r.status, "success");
  assert.deepEqual(r.data.parts.map((p: any) => p.intent), ["property_search", "market_stats"]);
  assert.match(r.response, /🏠 \*Listings\*\nproperty_search reply[\s\S]*📈 \*Market\*\nmarket_stats reply/);
  // The market clause doesn't name a city, so it gets the message's city; the search clause names its own.
  assert.deepEqual(calls.find((c) => c.intent === "market_stats"), { intent: "market_stats", text: "tell me whether prices are rising.", city: "Pasadena" });
  assert.equal(calls.find((c) => c.intent === "property_search")!.city, undefined);
});

test("a clause that names its own city keeps it", async () => {
  const { agents, calls } = fakeAgents();
  await orchestrate("Find homes in San Diego and tell me if prices are rising in Irvine", "u2", agents);
  assert.equal(calls.find((c) => c.intent === "market_stats")!.city, undefined);
});

test("one agent failing doesn't sink the others", async () => {
  const { agents } = fakeAgents({
    market_stats: async () => {
      throw new Error("MySQL down");
    },
  });
  const original = console.error;
  console.error = () => {};
  try {
    const r = (await orchestrate(HANDBOOK, "u3", agents)) as AgentResult<any>;
    assert.equal(r.status, "success");
    assert.deepEqual(r.data.parts.map((p: any) => p.status), ["success", "error"]);
    assert.match(r.response, /couldn't be answered/);
  } finally {
    console.error = original;
  }
});

test("a single request returns that agent's result unchanged", async () => {
  const { agents } = fakeAgents();
  const r = await orchestrate("What does DOM mean?", "u4", agents);
  assert.deepEqual(r, { status: "success", intent: "knowledge", response: "knowledge reply", data: { text: "What does DOM mean?" } });
});

test("combined status: any answer is success; follow-ups next; all failed is an error", () => {
  assert.equal(combinedStatus(["needs_input", "success"]), "success");
  assert.equal(combinedStatus(["needs_input", "error"]), "needs_input");
  assert.equal(combinedStatus(["empty", "error"]), "empty");
  assert.equal(combinedStatus(["error", "error"]), "error");
  const r = combineResults([
    { intent: "knowledge", text: "q", status: "success", response: "a" },
    { intent: "market_stats", text: "q2", status: "needs_input", response: "Which city?" },
  ]);
  assert.equal(r.intent, "mixed");
  assert.equal(r.response, "📚 *Definitions*\na\n\n━━━━━━━━━━\n\n📈 *Market*\nWhich city?");
});
