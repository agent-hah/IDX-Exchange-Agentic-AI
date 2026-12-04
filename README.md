# IDX Exchange Multi-Agent Real Estate Assistant

AI Agentic Engineer internship project for IDX Exchange (Summer 2026).

An OpenClaw-based multi-agent assistant that answers real estate questions over real California MLS data: natural-language property search, multi-turn conversations, market analytics, semantic search, "more like this" recommendations and a RAG knowledge assistant today, with orchestration and email workflows to come.

## Status

| Week | Module | Status |
|---|---|---|
| 0 | Environment setup | Done |
| 1 | Architecture fundamentals | Done ([architecture_documentation.md](architecture_documentation.md)) |
| 2 | Natural-language property search | Done |
| 3 | MLS database integration | Done |
| 4 | Conversational property search | Done |
| 5 | Market statistics agent | Done |
| 6 | Embeddings & semantic search | Done |
| — | OpenClaw integration (tool plugin) | Done: the agents answer over WhatsApp |
| 7 | Recommendation engine | Done ([proof](#week-7-recommendation-engine)) |
| 8 | RAG knowledge assistant | Done ([proof](#week-8-rag-knowledge-assistant)) |
| 9 | Multi-agent orchestration | Done ([proof](#week-9-multi-agent-orchestration)) |
| 10–12 | WhatsApp layer, email, capstone | Upcoming |

See [architecture_documentation.md](architecture_documentation.md) for how the pieces fit together and a file-by-file code map.

---

## Setup (Week 0)

### Prerequisites

- **Git**
- **Node.js 24.22.1+** (the OpenClaw submodule requires it; Node 26 also works). Project scripts run TypeScript directly with Node's built-in type stripping, so there is no build step.
- **MySQL 8.0+**: the market-stats queries use window functions (`ROW_NUMBER() OVER ...`), which MySQL 5.7 does not have.
- **A Gemini API key** for the LLM features
- **A phone with WhatsApp** for the channel setup
- **The MLS dumps** `rets_property.sql` and `california_sold.sql`, provided by IDX Exchange (not in this repo)

### 1. Clone the repo (with the OpenClaw submodule)

```bash
git clone --recurse-submodules https://github.com/agent-hah/IDX-Exchange-Agentic-AI.git
cd IDX-Exchange-Agentic-AI
npm install
```

If you already cloned without `--recurse-submodules`, run `git submodule update --init`.

### 2. Install and onboard OpenClaw

```bash
npm install -g openclaw@latest --allow-scripts=openclaw
openclaw onboard --install-daemon
openclaw gateway status
```

Onboarding checks model access, creates the workspace, and starts the Gateway. `openclaw dashboard` opens the Control UI if you want to send a test message there. (The `openclaw/` submodule is the framework source for reference; you don't need to build it.)

### 3. Create the database and import the MLS data

```bash
mysql -h 127.0.0.1 -u root -p -e "CREATE DATABASE idx_exchange CHARACTER SET utf8mb4;"

mysql -h 127.0.0.1 -u root -p idx_exchange < rets_property.sql     # active listings, 130+ columns
mysql -h 127.0.0.1 -u root -p idx_exchange < california_sold.sql   # sold comps, 46 columns
```

The `rets_property` import also builds a `FULLTEXT` index on `L_Remarks`, so allow it extra time.

Verify the row counts:

```bash
mysql -h 127.0.0.1 -u root -p idx_exchange -e "SELECT
  (SELECT COUNT(*) FROM rets_property)   AS active_listings,
  (SELECT COUNT(*) FROM california_sold) AS sold_comps;"
```

> Use `-h 127.0.0.1`. Without it, the `mysql` client looks for a socket file (`/tmp/mysql.sock`), and fails with `ERROR 2002` on setups that don't create one (e.g. Docker).

### 4. Configure environment variables

```bash
cp .env.example .env
```

Then fill in `.env`:

```bash
GEMINI_API_KEY=...

MYSQL_HOST=127.0.0.1
MYSQL_USER=root
MYSQL_PASSWORD=your_mysql_password
MYSQL_DATABASE=idx_exchange

EMAIL_USER=your_email@gmail.com
EMAIL_PASSWORD=your_gmail_app_password   # a Gmail app password, not your login password

# Optional: pin the end of market-stats windows (YYYY-MM-DD).
# MARKET_ANCHOR_DATE=2026-09-17

# Optional: Week 6 embedding settings (defaults shown).
# GEMINI_EMBED_MODEL=gemini-embedding-2
# EMBED_DIMS=768
# EMBED_TPM=25000   # tokens/min budget for the indexer; raise on a paid tier
```

`.env` is git-ignored. Never commit it.

### 5. Link WhatsApp

```bash
openclaw channels login --channel whatsapp
```

Scan the QR code from WhatsApp → **Settings → Linked Devices → Link a device**.

### 6. Connect the agents to OpenClaw

The agents reach OpenClaw through a tool plugin in `openclaw-plugin/`. Install it from the repo root (it runs straight from the repo, no build step):

```bash
openclaw plugins install --link ./openclaw-plugin
openclaw plugins inspect idx-exchange --runtime     # should list idx_property_search, idx_market_stats, idx_semantic_search, idx_recommend, idx_knowledge, idx_assistant
openclaw skills list | grep idx-real-estate          # the bundled skill that tells the agent to use these tools
```

OpenClaw asks you to approve the plugin's capabilities on install.

Give each WhatsApp chat its own session (recommended):

```bash
openclaw config set session.dmScope per-channel-peer
openclaw gateway restart
```

With the default (`main`), every DM shares the agent's single main session, along with CLI runs that don't pass `--session-key`. That session can't be archived, and a long history in it leaks old criteria into new questions. `per-channel-peer` keeps WhatsApp separate; undo it with `openclaw config set session.dmScope main`.

Add your own number to the WhatsApp allowlist, so chat commands like `/new` work when you message yourself:

```bash
openclaw config get channels.whatsapp.allowFrom --json    # see who is allowed now
openclaw config set channels.whatsapp.allowFrom '["+15551234567"]' --strict-json   # your number, E.164 format; keep any numbers already listed
```

Self-chat messages reach the agent even without this, but **commands** are only accepted from senders in `allowFrom`. Without your number there, `/new` is silently treated as an ordinary message and the conversation (and its old filters) carries on.

Turn off the reply prefix (optional). With your number in `allowFrom`, OpenClaw's self-chat safeguards switch on and start every reply with the agent's identity name (e.g. `[Chief of Staff]`) unless a response prefix is configured. An empty prefix turns it off:

```bash
openclaw config set channels.whatsapp.responsePrefix '""' --strict-json
openclaw gateway restart
```

Check it end to end:

```bash
openclaw agent --message "Is now a good time to buy in San Diego?"
```

The answer should quote numbers from your data (e.g. the closed-sales count and the Mar–Sep 2026 date range), not general knowledge. **MySQL must be running** (external drive attached) whenever OpenClaw answers real estate questions; if it isn't, the agent says the data is unavailable instead of guessing.

After editing agent code, reload the plugin with `openclaw plugins reload idx-exchange`. If you added or renamed a tool, OpenClaw asks you to approve the change: `openclaw plugins reload idx-exchange --accept-capabilities`.

### 7. Build the listing embeddings (Week 6)

Semantic search, and the description part of recommendations, only cover listings that have been embedded. The indexer saves each batch as it goes, so it's safe to stop and re-run.

```bash
npm run embed:listings -- --dry-run                               # counts + token estimate, no API calls
npm run embed:listings -- --city Irvine --city Pasadena           # the cities you'll demo first
npm run embed:listings                                            # everything (see the daily limit below)
```

**The free tier allows 1,000 embeddings per day** (Gemini Embedding 2: 1,000 requests per day, and each listing counts as one request even inside a batch call). Embedding all ~55K active listings would take about 55 days, so embed the cities you need: a few thousand listings is a few days. When the daily quota runs out, the indexer stops cleanly; run the same command the next day and it picks up where it left off. The dry run's time estimate only accounts for the per-minute token limit, not the daily one. On a paid tier the full set takes hours. Check how far a city has got:

```sql
SELECT r.L_City, COUNT(*) AS active, COUNT(e.L_ListingID) AS embedded
FROM rets_property r
LEFT JOIN listing_embeddings e ON e.L_ListingID = r.L_ListingID
WHERE r.L_Status = 'Active' AND r.L_City IN ('Irvine', 'Pasadena')
GROUP BY r.L_City;
```

The Week 8 knowledge index (~750 chunks) uses the same daily quota, so don't run both on the same day.

### 8. Build the knowledge index (Week 8)

The RAG assistant answers definition and data questions from indexed documents. Build its sources, then embed them:

```bash
mkdir -p knowledge/raw && curl -sSL -o knowledge/raw/trestle_property.html \
  https://api.cotality.com/trestle/Documentation/MetaData/Resource/Property
npm run convert:trestle                  # → knowledge/generated/trestle_property_fields.md
npm run export:market                    # → docs/market_reports/*.md (Week 5 summaries)
npm run index:knowledge -- --dry-run     # documents and chunk counts, no API calls
npm run index:knowledge                  # ~750 chunks, a few minutes on the free tier
```

Re-run `npm run index:knowledge` after editing anything under `knowledge/` or re-exporting the market summaries; only changed chunks are re-embedded. `knowledge/raw/` and `knowledge/generated/` are git-ignored, so run these steps after cloning.

### 9. Check that everything works

```bash
npm test                # unit tests: parsers, routing, vector math, formatting (no database or API key)
npm run test:db         # Weeks 2–5, 7 and 9 against MySQL
npm run test:semantic   # Week 6 against MySQL + Gemini (needs some embedded listings)
npm run test:rag        # Week 8 against MySQL + Gemini (needs the knowledge index)
npm run typecheck
```

Then send a test message to the agent over WhatsApp, e.g. *"Find homes in Irvine"*, *"Is now a good time to buy in San Diego?"* or *"charming craftsman with mountain views and character"*. For Week 7, send `/new`, search (*"3-bedroom homes in Irvine under $1.5M"*), then reply *"more like #2"*. For Week 8, ask the handbook's questions: *"What does DOM mean?"*, *"What columns are in california_sold?"*, *"What is a list-to-close ratio?"* For Week 9, send a mixed request: *"Find me affordable homes in Pasadena and tell me whether prices are rising."*

---

## Commands

| Command | What it does |
|---|---|
| `npm test` | Unit tests (`test/unit/`, no database or API key): Week 2 and Week 5 parsers, Week 6 routing, vector math and listing text, shared SQL/formatting helpers, and a guard that the embedded text hasn't changed |
| `npm run test:db` | Integration tests against MySQL (`test/integration/`): multi-turn search, filters and the 50-row cap, market reports and SQL sanity checks, recommendations, the orchestrator's mixed requests, routing |
| `npm run test:semantic` | Week 6 against MySQL + Gemini: semantic queries, ordering, hard filters, self-retrieval, routing |
| `npm run test:rag` | Week 8 against MySQL + Gemini: the three handbook questions, a legacy field name, source citations, routing |
| `npm run export:market` | Writes Markdown market summaries to `docs/market_reports/` (Week 8 RAG source). Pass city names to override the default list: `npm run export:market -- Irvine "San Diego"` |
| `npm run convert:trestle` | Week 8: converts the downloaded Trestle Property field page (`knowledge/raw/trestle_property.html`) to Markdown |
| `npm run index:knowledge` | Week 8: writes the live column list, chunks every knowledge document, embeds new/changed chunks into `knowledge_chunks`, removes stale ones. Flags: `--dry-run`, `--force`, `--no-live-schema` |
| `npm run embed:listings` | Week 6: embed active listings into `listing_embeddings`. Flags: `--dry-run`, `--city <name>` (repeatable), `--limit <n>`, `--max-chars <n>`, `--force` |
| `npm run typecheck` | TypeScript type check (`tsc --noEmit`) |

Tests use Node's built-in runner (`node:test`); run one file with `node --test test/unit/marketParser.test.ts`.

---

## What each week added

### Week 2: Natural-language property search

`src/agents/propertySearch/parser.ts` parses free text like *"3-bedroom condos in Irvine under $1.5M with a pool"* into structured filters (city, max price, beds, baths, sqft, type or several types, pool, view). Type words match whole words only, so "Oakland" isn't read as land.

### Week 3: MLS database integration

`src/db/connection.ts` (mysql2 connection pool) and `src/agents/propertySearch/queries.ts` turn those filters into parameterized SQL over `rets_property`, with pagination, plus a sold-comps query over `california_sold`.

### Week 4: Conversational property search

`src/memory/session.ts` keeps per-user state. `src/agents/propertySearch/agent.ts` merges each new message into it, asks follow-ups (city → budget → bedrooms) until it has enough to search, then returns formatted property cards.

### Week 5: Market statistics agent

`marketStatsAgent` answers questions like *"Is now a good time to buy in San Diego?"* from `california_sold`. For a city, ZIP or property type it reports:
- median and average close price, and price per sq ft
- days on market
- list-to-close ratio and % sold at or above list
- months of supply, with active inventory from `rets_property`
- a monthly trend
- year-over-year changes, when the data covers a prior year
- a buyer's/seller's market read

Questions without a location get a statewide leaderboard of the busiest cities. See the Week 5 section of the architecture doc for details.

### Week 6: Embeddings & semantic search

`semanticSearchAgent` handles descriptive queries like *"charming craftsman with mountain views and character"*.
- **Indexing (once):** each active listing's details and remarks are embedded with Gemini (`gemini-embedding-2`, 768 dimensions) and stored in a new `listing_embeddings` table.
- **Search:** the query is embedded with one API call, compared against every stored vector in memory (cosine similarity), and the top 5 active listings come back.
- **Hybrid filters:** limits the Week 2 parser finds (city, max price, beds, baths, sqft, type) narrow the candidates first.
- **Session:** results are saved to `lastResults` for the Week 7 recommendation engine.

### Week 7: Recommendation engine

`recommendationAgent` answers *"more like #2"* or *"similar to 59 Fox Hollow"*.
- **Which listing:** `#2`, "the second one" or "the last one" refer to the last list shown (search, semantic search, or earlier recommendations); an address works too.
- **Candidates:** active listings within $300K of its price, same city first, widening to other cities if there are fewer than 5.
- **Score (0–100):** structured match up to 60 (price 20, same bedrooms 15, same city 15, size 10) plus description similarity up to 40, from the Week 6 embeddings. A listing that isn't embedded yet is scored on the 60 structured points only.
- **Comps check:** each of the top 5 is compared with residential sales in the same city within ±20% of its size over the data's last 6 months: comp price = average $/sqft × its sqft, then "below / in line with / above comps".
- **Session:** the recommendations become the new `lastResults`, so *"more like #3"* chains.

**On WhatsApp:** A fresh chat (`/new`), a search, then *"more like #2"*: five similar active listings, each with a match score and a sold-comps check. (Taken before the `[Chief of Staff]` reply prefix was turned off.)

<img src="docs/images/week7-whatsapp-recommendations.png" alt="WhatsApp: a search for 3-bedroom homes in Irvine under $1.5M, then 'more like #2' returns five similar listings with match scores and comp checks" width="420">

### Week 8: RAG knowledge assistant

`knowledgeAgent` answers concept and data questions like *"What does DOM mean?"* or *"What columns are in california_sold?"* from indexed documents instead of the model's memory.
- **Sources:** a real estate glossary (written for this project in place of the Real Estate Data Analyst Primer, which isn't publicly available), the handbook's schema reference (for IDX legacy fields like `LM_Int2_3`), Trestle's RESO field definitions, the live MySQL column list, and the Week 5 market summaries.
- **Indexing (once):** documents are split at their headings, packed into ~600-character chunks with ~100 characters of overlap (whole lines, table headers repeated), embedded with Gemini and stored in `knowledge_chunks`.
- **Retrieval:** the question is embedded, scored against every chunk (cosine similarity plus a small boost for exact terms like `DOM` or `california_sold`), and the top 4 *sections* come back whole, so a table isn't cut off.
- **Answer:** OpenClaw's model writes the reply from those passages only, with a "Source:" line. The handbook's separate LLM call isn't needed, because OpenClaw's model already is one.

**On WhatsApp:** The handbook's three RAG questions, answered from the indexed documents with a source line. The column list (46 columns) comes from the live MySQL schema, not the handbook.

<img src="docs/images/week8-whatsapp-knowledge.png" alt="WhatsApp: 'What does DOM mean?', 'What are the columns in california_sold?' and 'What is a list-to-close ratio?' answered from the knowledge base, with sources" width="640">

### Week 9: Multi-agent orchestration

`orchestrate()` (`src/orchestrator/`) is the single entry point for every message, and replaces the old keyword router.
- **Plan:** the message is split into clauses (at sentence breaks, and at "and / also / then" before a new request), and each clause is classified with the agents' own detectors. *"Find me affordable homes in Pasadena and tell me whether prices are rising"* → property search + market stats. A clause with no signal of its own ("What about condos?", "Thanks!") continues the request before it.
- **Run:** the agents run in parallel (`Promise.allSettled`, up to 3). The city named in the message is passed to any part that doesn't name its own, so "tell me whether prices are rising" knows it's Pasadena. One agent failing doesn't sink the others.
- **Merge:** one reply with a labeled section per agent (`intent: "mixed"`). A message that needs only one agent gets that agent's reply unchanged.
- **In OpenClaw:** the `idx_assistant` tool calls the orchestrator with the user's whole message. The five specialist tools stay, for single requests where the model can fill in structured details (budget, bedrooms, ZIP, result number).

**On WhatsApp:** The handbook's mixed request in one message: the orchestrator ran property search and market stats in parallel. The market part answered for Pasadena (the city named in the search part), and the search part asked for a budget, since "affordable" isn't a number. The follow-ups ("Under $1.3M", "3 bedrooms") then continued the search conversation.

<img src="docs/images/week9-whatsapp-orchestrator.png" alt="WhatsApp: 'Find my affordable homes in Pasadena and tell me whether prices are rising' returns a Pasadena market snapshot and a budget question; then 'Under $1.3M' and '3 bedrooms' return Pasadena listings" width="640">

---

## Repository structure

```text
src/
  index.ts                route(text, userId) → the Week 9 orchestrator
  config.ts               All environment settings (reads .env once)
  types.ts                AgentResult: the shape every agent returns
  orchestrator/           Week 9
    plan.ts                 split a message into clauses, pick the agent for each
    orchestrate.ts          run the agents in parallel, share the city, merge replies
  agents/                 One folder per agent: parser → queries → agent
    propertySearch/       Weeks 2–4
      parser.ts             free text → PropertyFilters
      queries.ts            SQL over rets_property / california_sold
      agent.ts              conversational search (follow-ups, property cards)
    marketStats/          Week 5
      parser.ts             free text → MarketFilters, market-question detection
      queries.ts            market analytics SQL, getMarketReport()
      agent.ts              market snapshot formatting + buyer/seller read
    semanticSearch/       Week 6
      intent.ts             detects descriptive (semantic) queries
      search.ts             hybrid filter + vector ranking (reused by Week 7)
      agent.ts              WhatsApp cards + session results
    recommendation/       Week 7
      intent.ts             "more like #2" detection, which listing is meant
      scoring.ts            hybrid similarity score (structured 60 + semantic 40)
      queries.ts            target lookup, candidates, sold-comps check
      agent.ts              ranking, comp verdicts, WhatsApp formatting
    knowledge/            Week 8 (RAG)
      chunker.ts            heading-aware chunking (600/100), table headers kept
      sources.ts            which documents get indexed
      store.ts              knowledge_chunks table + cached in-memory index
      retrieve.ts           question → top sections (cosine + exact-term boost)
      intent.ts             definition / schema question detection
      agent.ts              passages + sources for the model
  db/
    connection.ts         MySQL connection pool + query() helper
    listingFilters.ts     The one place filters become SQL over rets_property
  embeddings/             Week 6 building blocks
    gemini.ts             Gemini embedding client (rate limiting, retries)
    listingText.ts        the text embedded for each listing
    store.ts              listing_embeddings table + in-memory vector index
    vectorMath.ts         normalize, dot product, BLOB encoding, top-k
  memory/session.ts       Per-user session state
  utils/format.ts         Money, percent and date formatting
  scripts/
    buildListingEmbeddings.ts  Week 6: resumable listing indexer
    exportMarketReports.ts     Week 5 → Week 8: Markdown market summaries
    buildKnowledgeIndex.ts     Week 8: chunk + embed the knowledge documents
    convertTrestleDocs.ts      Week 8: Trestle field page (HTML) → Markdown
knowledge/                Week 8 RAG sources: glossary.md, schema_reference.md
  raw/, generated/          downloaded / generated sources (git-ignored)
test/
  unit/                   No database or API key needed (npm test)
  integration/            Need MySQL, and Gemini for semantic search and RAG (npm run test:db / test:semantic / test:rag)
openclaw-plugin/          OpenClaw tool plugin: exposes the agents as tools
  index.ts                register(api): idx_property_search, idx_market_stats, idx_semantic_search, idx_recommend, idx_knowledge, idx_assistant
  openclaw.plugin.json    manifest (tool contracts, bundled skills)
  skills/idx-real-estate/ SKILL.md telling OpenClaw's agent when to use the tools
openclaw/                 OpenClaw framework (git submodule)
docs/images/              Screenshots used in the docs
architecture_documentation.md
```

---

## Data and security

The MLS datasets are stored locally in MySQL and are **not** committed. `.gitignore` excludes:

- `.env` and any credentials
- SQL dumps (`*.sql`) and raw data files (`*.csv`)
- `node_modules/`

Agent queries return at most 50 rows at a time, and no email will ever be sent without explicit human approval (Week 11).

### Notes on the dataset

The handbook describes `california_sold` as covering 2021–2025. The copy used here has **98,552 residential sales closed Mar 18 – Sep 17, 2026**, plus 4 rows with typo close dates in 2028–2072, which the code ignores. As a result, market reports cover about 6 months and year-over-year comparisons are not available. The code adapts automatically if a longer dataset is imported.

---

## Troubleshooting

- **`ERROR 2002 ... /tmp/mysql.sock`**: add `-h 127.0.0.1` to the `mysql` command.
- **`npx ts-node` crashes with `Cannot read properties of undefined (reading 'fileExists')`**: ts-node does not support TypeScript 7. Run files with `node` instead (see Commands).
- **WhatsApp answers sound generic and don't match your data**: OpenClaw isn't calling the tools. Check `openclaw plugins inspect idx-exchange --runtime`, reload with `openclaw plugins reload idx-exchange`, then send `/new` to start a fresh session. To see which tools a run used: `openclaw agent --agent coordinator --json --message "…"` and look at `successfulToolNames`.
- **`openclaw: command not found`**: if you run OpenClaw from the submodule, use `pnpm openclaw …` inside `openclaw/`, or add `alias openclaw="pnpm --silent --dir <repo>/openclaw openclaw"` to your shell config. Commands that take an agent need `--agent coordinator` when several agents are configured.
- **`/new` (or another command) in your WhatsApp self-chat is ignored, and the agent just keeps the conversation going**: your number isn't in `channels.whatsapp.allowFrom`, so OpenClaw doesn't accept commands from you. Add it (setup step 6) and restart the gateway.
- **Replies start with `[Chief of Staff]` (or another agent name)**: that's the self-chat identity prefix. Set `channels.whatsapp.responsePrefix` to `""` (setup step 6) and restart the gateway.
- **`openclaw plugins reload` is refused after adding a tool**: the plugin's capabilities changed; re-run with `--accept-capabilities`.
- **"more like #2" asks which listing you mean**: the chat has no recent results (e.g. after `/new` or a plugin reload, since sessions live in memory). Search again first, or give the address.
- **Week 7 match scores never go above ~60**: the listings aren't embedded yet, so only the 60 structured points count. Embed that city with `npm run embed:listings -- --city <City>`.
- **WhatsApp keeps reusing an old budget or old results, even after `/new`**: the chat is in the agent's shared main session, which still holds the earlier conversation. Set `session.dmScope` to `per-channel-peer` (see setup step 6) and restart the gateway. To confirm, check that WhatsApp's `idx_*` calls run under a new session id, not `agent:<agent>:main`.
- **The agent says the MLS data is unavailable**: the plugin couldn't query MySQL. Find the reason with `openclaw logs --limit 3000 --plain | grep -A2 -E "Skill Error|\[idx-exchange\]"`:
  - `ECONNREFUSED`: MySQL isn't running (external drive unplugged, or the MySQL container stopped).
  - `Access denied`: wrong credentials. Check the `[idx-exchange] settings from …` line in the logs to see which `.env` the plugin loaded. To point it at a different file: `openclaw config set plugins.entries.idx-exchange.config.envFile /path/to/IDX-Exchange/.env`, then `openclaw plugins reload idx-exchange`.
  - Values in the repo's `.env` take priority over environment variables the OpenClaw Gateway inherited.
- **Adding a new agent**: create `src/agents/<name>/` with `parser.ts`, `queries.ts` and `agent.ts`; return an `AgentResult` (`src/types.ts`); build any rets_property filters with `activeListingWhere()` (`src/db/listingFilters.ts`). Add it to `AGENTS` (and a label) in `src/orchestrator/orchestrate.ts` and its detector to `classify()` in `src/orchestrator/plan.ts`. Then expose it as a tool in `openclaw-plugin/index.ts`, add the tool name to `contracts.tools` in `openclaw.plugin.json`, and mention it in the skill.
- **`SyntaxError: ... does not provide an export named 'X'`**: a type is being imported without the `type` keyword. Use `import type { X }` or `import { type X }`, and include the `.ts` extension in relative imports.
- **Market stats SQL errors near `OVER`**: MySQL is older than 8.0.
- **Semantic search says "isn't set up yet"**: no embeddings exist; run `npm run embed:listings`.
- **Knowledge questions say "the knowledge base isn't indexed yet"**: run `npm run index:knowledge` (see setup step 8).
- **WhatsApp stops replying, and `openclaw channels status` shows `ENOTFOUND web.whatsapp.com` … stopped**: the network dropped (e.g. sleep or a Wi-Fi change) and the channel didn't reconnect. Run `openclaw gateway restart`. If it keeps failing, check `nslookup web.whatsapp.com`; some networks block WhatsApp.
- **WhatsApp replies with a Gemini `429 … RESOURCE_EXHAUSTED` error**: the chat model's tokens-per-minute limit was hit. Every model call resends OpenClaw's prompt and tool definitions (about 14K tokens), and one message takes at least two calls, so retries and resent messages add up fast. Wait a minute and send the message once. The Gemma fallback can't help here: its 16K tokens-per-minute limit barely fits one call.
- **`Gemini embeddings 429` repeating, or the indexer stops with "daily embedding quota reached"**: that's the free-tier limit (1,000 embeddings per day). Re-run the next day; it resumes where it stopped. Lower `EMBED_TPM` in `.env` if per-minute 429s are frequent.
