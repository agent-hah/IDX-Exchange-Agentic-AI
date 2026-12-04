/** Week 9 against the live database.  npm run test:db */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeConnection } from "../../src/db/connection.ts";
import { orchestrate } from "../../src/orchestrator/orchestrate.ts";
import { route } from "../../src/index.ts";

after(() => closeConnection());

const parts = (r: any) => r.data.parts.map((p: any) => `${p.intent}:${p.status}`);

test("handbook example: property search + market stats in parallel, merged", async () => {
  const r: any = await orchestrate("Find me affordable homes in Pasadena and tell me whether prices are rising.", `it_orch_${Date.now()}`);
  console.log(r.response);
  assert.equal(r.intent, "mixed");
  assert.deepEqual(r.data.parts.map((p: any) => p.intent), ["property_search", "market_stats"]);
  const market = r.data.parts[1];
  assert.equal(market.status, "success", market.response);
  assert.match(market.response, /Pasadena/, "the market part used the city from the search clause");
  assert.ok(["success", "needs_input"].includes(r.data.parts[0].status), "search answered or asked for a budget");
});

test("search with full criteria + market question", async () => {
  const r: any = await orchestrate("Find 3 bedroom homes in Irvine under $2M and what's the median price there?", `it_orch2_${Date.now()}`);
  assert.deepEqual(parts(r), ["property_search:success", "market_stats:success"]);
  assert.match(r.response, /🏠 \*Listings\*[\s\S]*📈 \*Market\*/);
});

test("single requests still go to one agent, unchanged", async () => {
  assert.equal((await route("Are prices rising in Irvine?", "it_orch3")).intent, "market_stats");
  assert.equal((await route("Find homes in Irvine", "it_orch4")).intent, "property_search");
});

test("a follow-up after a mixed message continues the search conversation", async () => {
  const user = `it_orch5_${Date.now()}`;
  await orchestrate("Find me homes in Pasadena and tell me whether prices are rising.", user);
  const r = await route("Under $1.5M with 3 bedrooms", user);
  assert.equal(r.intent, "property_search");
  assert.notEqual(r.status, "error", r.response);
});
