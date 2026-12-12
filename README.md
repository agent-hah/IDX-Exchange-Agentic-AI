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
| 10 | WhatsApp integration layer | Done ([proof](#week-10-whatsapp-integration-layer)) |
| 11 | Email agents & safety guardrails | Done ([proof](#week-11-email-agents--safety-guardrails)) |
| 12 | Capstone demo | Upcoming |

See [architecture_documentation.md](architecture_documentation.md) for how the pieces fit together and a file-by-file code map.

---

## Setup (Week 0)

### Prerequisites

- **Git**
- **Node.js 24.22.1+** (the OpenClaw submodule requires it; Node 26 also works). Project scripts run TypeScript directly with Node's built-in type stripping, so there is no build step.
- **MySQL 8.0+**: the market-stats queries use window functions (`ROW_NUMBER() OVER ...`), which MySQL 5.7 does not have.
- **A Gemini API key** for the LLM features
- **[Ollama](https://ollama.com)** (recommended) to run the EmbeddingGemma 2 embedding model locally: free, no quota. The Gemini free tier can embed only ~1,000 listings a day.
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

# Week 11 email. Leave these empty to keep approved emails on this computer (./outbox/*.eml).
EMAIL_USER=your_email@gmail.com
EMAIL_PASSWORD=abcd efgh ijkl mnop   # a Gmail App Password, not your login password

# Optional: pin the end of market-stats windows (YYYY-MM-DD).
# MARKET_ANCHOR_DATE=2026-09-17

# Embeddings (Weeks 6–8): run EmbeddingGemma 2 locally in Ollama (recommended)…
EMBED_PROVIDER=ollama
# OLLAMA_EMBED_MODEL=embeddinggemma-2:270m
# OLLAMA_URL=http://127.0.0.1:11434
# …or use the Gemini API instead (free tier: ~1,000 embeddings/day):
# EMBED_PROVIDER=gemini
# GEMINI_EMBED_MODEL=gemini-embedding-2
# EMBED_TPM=25000   # Gemini tokens/min budget for the indexer; raise on a paid tier
# EMBED_DIMS=768    # both models produce 768-dim vectors
```

`.env` is git-ignored. Never commit it.

**Gmail App Password (Week 11, optional, free).** Gmail doesn't accept your normal password from apps. Turn on 2-Step Verification for the Google account, then create an App Password at https://myaccount.google.com/apppasswords and paste the 16 characters into `EMAIL_PASSWORD` (spaces are fine). Without it, approved emails are written to `outbox/` as `.eml` files, which open in Mail exactly as they'd arrive.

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

Give the agent this assistant's identity (Week 10). OpenClaw injects the agent's workspace files into every prompt, and a fresh coordinator workspace describes a generic "Chief of Staff" persona, which answers greetings itself instead of calling the tools. Open the files and replace the persona:

```bash
open -e ~/.openclaw/workspace/coordinator/IDENTITY.md   # name: IDX Exchange home assistant
open -e ~/.openclaw/workspace/coordinator/AGENTS.md     # add the section below
```

```markdown
## IDX Exchange home assistant
You are the IDX Exchange home assistant for California real estate on WhatsApp.
For greetings ("hi", "hello"), "what can you do?", "help" and "start over", call `idx_assistant` with the user's message and send its reply.
Never describe yourself as a Chief of Staff or offer unrelated help.
```

Turn on email approvals (Week 11). Every email the agent sends needs your approval in WhatsApp. This routes OpenClaw's approval prompts back to the chat they came from, where you answer with a 👍 or 👎 reaction:

```bash
openclaw config set approvals.plugin '{"enabled": true, "mode": "session"}' --strict-json
openclaw gateway restart
```

Without it, OpenClaw still asks in the chat but you have to type the `/approve <id> allow-once` command it shows. If no approval route is available at all, the send is blocked; it never goes out unapproved.

Let the plugin see your current message (Week 11). When you answer a draft with just "Send" or "cancel", the plugin tells the model which email tool to call for that turn. Small models otherwise sometimes reply with chat text instead. OpenClaw requires this permission for plugins that read conversation turns:

```bash
openclaw config set plugins.entries.idx-exchange.hooks.allowConversationAccess true --strict-json
openclaw plugins reload idx-exchange --accept-capabilities
```

Check it end to end:

```bash
openclaw agent --message "Is now a good time to buy in San Diego?"
```

The answer should quote numbers from your data (e.g. the closed-sales count and the Mar–Sep 2026 date range), not general knowledge. **MySQL must be running** (external drive attached) whenever OpenClaw answers real estate questions; if it isn't, the agent says the data is unavailable instead of guessing.

After editing agent code, reload the plugin with `openclaw plugins reload idx-exchange`. If you added or renamed a tool, OpenClaw asks you to approve the change: `openclaw plugins reload idx-exchange --accept-capabilities`.

### 7. Build the listing embeddings (Week 6)

Semantic search, and the description part of recommendations, only cover listings that have been embedded. The indexer saves each batch as it goes, so it's safe to stop and re-run.

**Recommended: EmbeddingGemma 2 in Ollama (local, free, no quota).** All ~55K active listings take about 25 minutes on an Apple Silicon Mac.

```bash
brew install ollama                     # or download the app from ollama.com, then open it
ollama pull embeddinggemma-2:270m       # ~380 MB, text-only model
# .env: EMBED_PROVIDER=ollama
npm run embed:listings -- --dry-run     # counts, no embedding
caffeinate -ims npm run embed:listings  # keeps the Mac (and the MySQL drive) awake until it finishes
```

Ollama must also be running whenever you use the assistant, because every semantic search and knowledge question embeds the question. Turn on "launch at login" in the Ollama app.

**Alternative: Gemini API** (`EMBED_PROVIDER=gemini`). The free tier allows about 1,000 embeddings per day, and each listing counts as one, so all ~55K listings would take about 55 days. Embed only the cities you need (`npm run embed:listings -- --city Irvine --city Pasadena`), and re-run the same command each day: it stops cleanly at the daily limit and picks up where it left off. The dry run shows the estimate in days.

Vectors from different models can't be compared, so each stored vector records its model, and search only uses the current model's vectors. Both sets can be kept side by side: switching `EMBED_PROVIDER` back finds the old ones again. Check how many listings are embedded for the current model:

```sql
SELECT e.model, COUNT(*) AS embedded
FROM listing_embeddings e
JOIN rets_property r ON r.L_ListingID = e.L_ListingID AND r.L_Status = 'Active'
GROUP BY e.model;
```

### 8. Build the knowledge index (Week 8)

The RAG assistant answers definition and data questions from indexed documents. Build its sources, then embed them:

```bash
mkdir -p knowledge/raw && curl -sSL -o knowledge/raw/trestle_property.html \
  https://api.cotality.com/trestle/Documentation/MetaData/Resource/Property
npm run convert:trestle                  # → knowledge/generated/trestle_property_fields.md
npm run export:market                    # → docs/market_reports/*.md (Week 5 summaries)
npm run index:knowledge -- --dry-run     # documents and chunk counts, no API calls
npm run index:knowledge                  # ~750 chunks: about a minute with Ollama, a few minutes with Gemini
```

Re-run `npm run index:knowledge` after editing anything under `knowledge/`, re-exporting the market summaries, or switching `EMBED_PROVIDER`; only changed chunks are re-embedded. `knowledge/raw/` and `knowledge/generated/` are git-ignored, so run these steps after cloning.

### 9. Check that everything works

```bash
npm test                # unit tests: parsers, routing, vector math, formatting (no database or API key)
npm run test:db         # Weeks 2–5, 7 and 9 against MySQL
npm run test:semantic   # Week 6 against MySQL + embeddings (needs some embedded listings)
npm run test:rag        # Week 8 against MySQL + embeddings (needs the knowledge index)
npm run test:whatsapp   # Week 10: a scripted WhatsApp conversation, printed as a transcript
npm run test:email      # Week 11: drafts real emails, approves and "sends" them to a temporary outbox
npm run typecheck
```

Then send a test message to the agent over WhatsApp, e.g. *"Find homes in Irvine"*, *"Is now a good time to buy in San Diego?"* or *"charming craftsman with mountain views and character"*. For Week 7, send `/new`, search (*"3-bedroom homes in Irvine under $1.5M"*), then reply *"more like #2"*. For Week 8, ask the handbook's questions: *"What does DOM mean?"*, *"What columns are in california_sold?"*, *"What is a list-to-close ratio?"* For Week 9, send a mixed request: *"Find me affordable homes in Pasadena and tell me whether prices are rising."* For Week 10, send `/new`, then *"Hi"* (the help menu), a search, and *"start over"*. For Week 11, send *"Email me the weekly market report for Irvine at you@example.com"*, then *"send it"*, and approve it with 👍.

---

## Commands

| Command | What it does |
|---|---|
| `npm test` | Unit tests (`test/unit/`, no database or API key): Week 2 and Week 5 parsers, Week 6 routing, vector math and listing text, shared SQL/formatting helpers, a guard that the embedded text hasn't changed, and the Week 11 email safety guardrail suite |
| `npm run test:db` | Integration tests against MySQL (`test/integration/`): multi-turn search, filters and the 50-row cap, market reports and SQL sanity checks, recommendations, the orchestrator's mixed requests, routing |
| `npm run test:semantic` | Week 6 against MySQL + the embedding provider: semantic queries, ordering, hard filters, self-retrieval, routing |
| `npm run test:rag` | Week 8 against MySQL + the embedding provider: the three handbook questions, a legacy field name, source citations, routing |
| `npm run test:whatsapp` | Week 10 against MySQL + the embedding provider: a scripted WhatsApp conversation (help menu, search, "more like #2", market, knowledge, a mixed request, start over). Checks every reply's WhatsApp formatting and length, and prints the transcript |
| `npm run test:email` | Week 11 against MySQL: fills the weekly market report and property summary templates, drafts a summary, a listing alert and a market report through WhatsApp messages, approves and "sends" them to a temporary outbox (never Gmail), checks a sent draft can't be resent and the next alert skips listings already sent. Writes HTML previews to `outbox/previews/` |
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
- **Indexing (once):** each active listing's details and remarks are embedded (768 dimensions) and stored in a new `listing_embeddings` table. The model is EmbeddingGemma 2 running locally in Ollama, or Gemini's `gemini-embedding-2` (`EMBED_PROVIDER` in `.env`); see [Embedding providers](#embedding-providers-gemini-or-local-embeddinggemma).
- **Search:** the query is embedded with one API call, compared against every stored vector in memory (cosine similarity), and the top 5 active listings come back.
- **Hybrid filters:** limits the Week 2 parser finds (city, max price, beds, baths, sqft, type) narrow the candidates first.
- **Session:** results are saved to `lastResults` for the Week 7 recommendation engine.

#### Embedding providers: Gemini or local EmbeddingGemma

Week 6 started on Gemini's embedding API, but its free tier allows only ~1,000 embeddings a day: about 55 days for all 55K listings. So the embedding client (`src/embeddings/client.ts`) can also use **EmbeddingGemma 2** (`embeddinggemma-2:270m`, Google's open embedding model) running locally in Ollama, chosen with `EMBED_PROVIDER`. Both take the same task prefixes and produce 768-dim vectors. The full index took **about 25 minutes** locally, and on the same tests EmbeddingGemma matched or beat Gemini (details in the architecture doc). Recommendation match scores for Irvine went from a maximum of 60 (no embeddings) to 83–97.

**On WhatsApp:** with all 55K listings embedded, a description search draws on the whole state. The top match really is a Craftsman, and the rest are mountain-view homes.

<img src="docs/images/week6-whatsapp-semantic-statewide.png" alt="WhatsApp: 'I want something like charming craftsman with mountain views' returns a Monrovia Craftsman and mountain-view homes in Boulder Creek, Ramona, Twain Harte and Wrightwood" width="640">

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
- **Indexing (once):** documents are split at their headings, packed into ~600-character chunks with ~100 characters of overlap (whole lines, table headers repeated), embedded with the same model as the listings and stored in `knowledge_chunks`.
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

### Week 10: WhatsApp integration layer

`src/whatsapp/` is the handbook's `onWhatsAppMessage()`: the layer between the WhatsApp channel and the orchestrator. OpenClaw already owns the channel itself (the WhatsApp connection, the typing indicator while a turn runs, and splitting long messages), so this layer adds what is specific to this assistant.
- **Help menu and start over:** "hi", "hello", "help", "menu" or "what can you do?" (any capitalization) returns a menu of what the assistant can do, with an example for each agent. "start over", "new search", "reset" or "clear" clears the user's search.
- **WhatsApp formatting:** every reply passes through `formatForWhatsApp()`. Markdown tables become bullet lines, headings and `**bold**` become WhatsApp `*bold*`, links become "text (url)", and rules and extra blank lines are removed. Replies over 3,500 characters are cut at a paragraph or line break, with a note offering more detail.
- **Listing cards:** each result is a three-line card with emoji labels: address; price, beds/baths, size and type; days on market and photo count.
- **Errors:** an exception becomes *"Sorry, I hit an issue. Please try again."* instead of a failed reply.
- **Through OpenClaw's model:** the reply reaches WhatsApp through OpenClaw's model, which writes Markdown that OpenClaw converts to WhatsApp formatting. Two fixes made the cards arrive intact. The tool result now tells the model the user hasn't seen the text yet and must receive it in full, copied exactly; with the earlier "send it as is" wording, Flash Lite sent only a closing sentence. And `forOpenClawMarkdown()` turns our `*bold*` into Markdown `**bold**` before the model sees it, since OpenClaw would otherwise turn `*text*` into italics.
- **Persona:** the coordinator's workspace files described a generic "Chief of Staff", which answered "Hi" itself. They now describe this assistant and send greetings to the tool (setup step 6).

**On WhatsApp:** "Hi" returns the help menu with bold labels, and "3-bedroom homes in Irvine under 1.5M" returns the filters applied and five listing cards, relayed in full.

<img src="docs/images/week10-whatsapp-cards.png" alt="WhatsApp: 'Hi' returns the IDX Exchange help menu; '3-bedroom homes in Irvine under 1.5M' returns five Irvine listing cards with price, beds/baths, size, type, days on market and photo count" width="640">

### Week 11: Email agents & safety guardrails

`src/agents/email/` adds the handbook's four email workflows, with a draft-then-approve flow: **no email is ever sent without your explicit approval.**
- **Emails:**
  - **Weekly market report** for a city, from `california_sold`: this week's closings vs. the week before, the last 12 months, the monthly median trend, recent closings, and the buyer's/seller's market read.
  - **New-listing alerts:** saves your current search and emails matching active listings. The next alert skips listings it already sent.
  - **Property summary** of a listing you saw: photos, facts, price per sqft, and a price check against comparable sales.
  - **Recommendation digest:** the Week 7 similar homes, with match scores and comp checks.
- **Step 1, draft:** *"Email me the weekly market report for Irvine at you@example.com"* builds the email and stores it as a draft. WhatsApp shows a preview marked *not sent yet*. The agent never asks for an address it wasn't given, and reuses the one you gave earlier in the chat.
- **Step 2, approve:** reply *"send it"*. OpenClaw then pauses and asks you to approve that exact email (recipient and subject), and you answer with 👍 or 👎. Only 👍 sends it. *"cancel"* discards the draft.
- **Guardrails, enforced in code, not just in the prompt:**
  - The send tool refuses unless your 👍 came through for that exact draft. On approval, OpenClaw hands the tool a one-time secret token the approval step created; the model never sees it. The token is stored only as a hash, works once, expires after 6 minutes, and is tied to the recipient and content.
  - Each draft can be sent once, by the conversation that created it, within 60 minutes.
  - At most 20 sends per conversation per day.
  - Only one plain recipient address, so no header injection.
  - Everything from the database is HTML-escaped.
  - At most 10 listings per email (queries stay at 50 rows).
  - The password is never logged or shown, even inside an SMTP error.
- **Delivery:** through Gmail with an App Password. Without one, approved emails are written to `outbox/` as `.eml` files.
- **Tests:**
  - The safety guardrail suite (`test/unit/emailSafety.test.ts`, 28 tests) checks each handbook rule:
    - nothing is sent without approval, or when the approval is denied, expired, for another draft, or for changed content
    - no double sends
    - no credentials in errors
    - the approval gate itself
  - `npm run test:email` runs the whole flow against MySQL.

**On WhatsApp:** *"Email me the weekly market report for Irvine at …"* returns the draft, marked *not sent yet*. A single *"Send"*, capitalized the way a phone types it, brings up OpenClaw's approval prompt with the recipient and subject, and only Allow Once or Deny. After 👍, the email went out through Gmail. It arrived with the full report: this week vs. last, the period's stats, the monthly median table and recent closings.

<img src="docs/images/week11-whatsapp-email-draft.png" alt="WhatsApp: 'Email me the weekly market report for Irvine' returns an email draft preview marked not sent yet, with the report's numbers" width="640">

<img src="docs/images/week11-whatsapp-email-approval.png" alt="WhatsApp: after 'Send', OpenClaw shows 'Plugin approval required' for idx_email_send with the recipient and subject; a 👍 reaction approves it once and the assistant confirms it was sent via Gmail" width="640">

In this run the first *"Send"* got a second "would you like me to send it?" from the model. Two fixes followed:
- A "send" message (any capitalization) that reaches `idx_assistant` or `idx_email_draft` while a draft is waiting now brings up the same approval prompt.
- When the model didn't call any tool at all, the cause was Flash Lite answering "Send" with chat text. A `before_prompt_build` hook now catches a bare "Send" / "cancel" while a draft is waiting: it tells the model to call `idx_email_send` and narrows that turn's tools to the two email decisions.

The 👍 is still what actually sends.

---

## Repository structure

```text
src/
  index.ts                route(text, userId) → the Week 9 orchestrator
  config.ts               All environment settings (reads .env once)
  types.ts                AgentResult: the shape every agent returns
  agents/email/           Week 11 (drafts, approval-gated sending)
    agent.ts                emailAgent(): recipient, which email, compose, draft + preview (never sends)
    intent.ts               "email me…", "save this search", "send it", "cancel"
    compose.ts              MySQL data for each email (≤ 50-row queries)
    templates.ts            the four email templates (HTML + plain text)
    html.ts                 escaping, safe URLs, photo parsing, layout
    send.ts                 draftEmail() / sendApprovedEmail() with every send-time check
    approval.ts             one-time approval tokens (created by the approval gate, checked at send time)
    guard.ts                recipient, content, rate-limit and redaction rules
    store.ts                email_drafts + saved_searches tables (and in-memory versions for tests)
    transport.ts            Gmail (nodemailer) or the local outbox
  whatsapp/               Week 10
    handler.ts              onWhatsAppMessage(): help menu, start over, formatting, friendly errors
    format.ts               WhatsApp formatting, length cap, listing cards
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
    client.ts             the embedding API the agents use: picks Gemini or Ollama (EMBED_PROVIDER)
    gemini.ts             Gemini embedding client (rate limiting, retries, daily-quota stop)
    ollama.ts             local embeddings through Ollama (EmbeddingGemma 2)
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
  integration/            Need MySQL, plus the embedding provider for semantic search and RAG (npm run test:db / test:semantic / test:rag)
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
- **WhatsApp replies with a Gemini `429 … RESOURCE_EXHAUSTED` error even for one short message**: check `openclaw sessions list` for a session with a huge token count. Here it was `agent:coordinator:main`, the old shared session from before per-chat sessions (281K tokens, 5,187 messages). OpenClaw kept sending it to Gemini: it tried to compact it on every gateway restart (a ~250K-token request that can never fit the free tier's 250K tokens per minute) and ran a heartbeat on it every 30 minutes, using up the quota so the next real message got a 429. Fix: open the dashboard (http://127.0.0.1:18789/), select the coordinator agent, open **Home** (its main session) and send `/reset`; turn off the heartbeat with `openclaw config set agents.defaults.heartbeat.every '"0m"' --strict-json`. A normal WhatsApp turn is ~14K tokens (`/context detail` shows the breakdown). If it's a one-off, wait a minute and send the message once.
- **"Hi" gets a generic greeting (e.g. "I'm your Chief of Staff…") instead of the help menu**: the model is answering from the agent's workspace persona instead of calling `idx_assistant`. Update `IDENTITY.md` and `AGENTS.md` in `~/.openclaw/workspace/coordinator/` (setup step 6), then send `/new`.
- **A listing reply arrives as one sentence ("Let me know if you'd like more details") with no cards**: the model summarized the tool result instead of sending it. Check that the plugin is current (`openclaw plugins reload idx-exchange --accept-capabilities`) so results carry the "copy it in full" guidance, then send `/new` and ask again.
- **Bold text shows up as italics on WhatsApp**: OpenClaw reads the model's reply as Markdown, where `*text*` is italic. Tool results already use `**bold**`; if you add text, use `**bold**` too.
- **Replying "Send" to a draft gets a chat reply instead of the approval prompt**: give the plugin conversation access (`plugins.entries.idx-exchange.hooks.allowConversationAccess true`, setup step 6) and reload it. Without it, OpenClaw doesn't run the hook that points the model at `idx_email_send`, and a small model may answer with text.
- **"send it" doesn't bring up an approval prompt, or the send is "blocked"**: turn on plugin approvals (`approvals.plugin`, setup step 6) and restart the gateway. If OpenClaw shows an `/approve plugin:… allow-once` command instead of reactions, send that command. A blocked or denied send means nothing went out; ask again and approve it.
- **The agent says an email was sent but nothing arrived**: check where it went. Without a Gmail App Password it's written to `outbox/` (the reply says so). With Gmail, check Spam and the Sent folder of `EMAIL_USER`.
- **`Gmail refused the email: Invalid login` / `535`**: `EMAIL_PASSWORD` must be an App Password (2-Step Verification on, https://myaccount.google.com/apppasswords), not your Google password. Reload the plugin after editing `.env`.
- **"That draft expired" / "belongs to a different conversation"**: drafts last 60 minutes (`EMAIL_DRAFT_TTL_MIN`) and only the chat that drafted one can send it. `/new` starts a new conversation, so draft again.
- **`Cannot find package 'nodemailer'`**: run `npm install` in the repo (Week 11 added it).
- **`openclaw plugins reload` fails with just "The CLI command failed"** (e.g. right after `openclaw config set plugins.entries.idx-exchange…`): the config change already reloads the plugin, and the two reloads collide. Run `openclaw gateway restart`, then `openclaw plugins inspect idx-exchange --runtime`. For the real error, add `--json` to the reload command.
- **`openclaw doctor --fix` sits at "Stopped the managed Gateway for Doctor repair" with no new log lines**: press Ctrl-C, then `openclaw gateway restart`. Doctor unloads the gateway's LaunchAgent, and `restart` reloads it; `gateway start` alone reports "not loaded". If needed, `openclaw gateway install --force`.
- **"Ollama isn't reachable at http://127.0.0.1:11434"**: Ollama isn't running. Open the Ollama app (or run `ollama serve`) and try again. Semantic search and knowledge questions need it on every request.
- **"Ollama doesn't have the model … Run: ollama pull …"**: run the `ollama pull` command it shows.
- **Semantic search finds nothing, or says it isn't set up, right after switching `EMBED_PROVIDER`**: the new model has no vectors yet. Run `npm run embed:listings` and `npm run index:knowledge` with the new provider. Reload the plugin afterwards so WhatsApp picks up the `.env` change.
- **The first semantic search or recommendation after a restart takes several seconds**: it's loading all ~55K vectors (about 170 MB) into memory. Later searches reuse them.
- **`Gemini embeddings 429` repeating, or the indexer stops with "daily embedding quota reached"**: that's the free-tier limit (1,000 embeddings per day). Re-run the next day; it resumes where it stopped. Lower `EMBED_TPM` in `.env` if per-minute 429s are frequent.
