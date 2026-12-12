# IDX Exchange Multi-Agent Real Estate Assistant
## System Architecture & Workflow Documentation

This document outlines the architecture and execution flow for the production-grade multi-agent AI assistant built on the OpenClaw orchestration framework. The system handles natural language property searches, market analytics, and semantic recommendations by interacting with real-world Multiple Listing Service (MLS) datasets.

---

## 1. High-Level Workflow Diagram

The system operates on a linear, multi-step execution flow to process incoming requests and generate grounded data responses. 

```text
User WhatsApp  
      │
      ▼
OpenClaw Runtime (Channel Interface)
      │
      ▼
Orchestrator (Intent Routing)
      │
      ▼
Skill Selector 
      │
      ▼
Tool Execution (Database & APIs)
      │
      ▼
Memory Update (Session State)
      │
      ▼
Response User (WhatsApp)
```

### Request Lifecycle
1. **Ingestion:** A user sends a message via the WhatsApp communication channel.
2. **Runtime & Orchestration:** The OpenClaw runtime receives the payload and passes it to the Orchestrator, which acts as a central coordinator. The Orchestrator analyzes the query to determine the user's intent (e.g., search, market, recommend, or mixed) and routes it to the correct specialized agent.
3. **Skill & Tool Execution:** The target Skill evaluates the request and triggers typed async Tools. These tools translate the natural language intent into actionable code, such as parameterized MySQL queries or OpenAI embedding generation.
4. **Data Retrieval:** The tools execute against the core MLS datasets (`rets_property` for active listings or `california_sold` for historical comps). 
5. **Memory & State:** The agent updates the per-user Session Memory with the latest context and search results to support multi-turn conversational follow-ups.
6. **Delivery:** The structured data is synthesized into a formatted text response and returned to the user via WhatsApp.

---

## 2. Core Architectural Components

The OpenClaw runtime manages several modular components to ensure seamless multi-agent functionality:

* **Channels:** The communication interfaces that connect the AI to the user. The primary channels are WhatsApp (for real-time chat) and Email (for alerts and reports).
* **Orchestrator:** The routing engine responsible for analyzing incoming natural language queries and directing them to the appropriate specialized skill or agent. It can also split complex "mixed-intent" queries across multiple agents.
* **Sessions:** The per-user tracking layer that maintains conversation state, allowing the agent to remember applied filters, budget constraints, and recent property results across multi-turn interactions.
* **Skills:** Modular units of capability assigned to specific tasks, such as property search, generating market statistics, or executing Retrieval-Augmented Generation (RAG).
* **Tools:** Typed asynchronous functions that agents call to perform concrete actions, such as fetching current time, executing database queries, or generating vector embeddings.
* **Memory:** The storage system managing both short-term session state and long-term vector embeddings for semantic search.

---

## 3. Specialized Skill Directory

The Orchestrator dynamically equips the core cognitive engine with modular skills to handle diverse user intents. By hot-swapping these capability packages, the system can execute the following specialized workflows:

- **Property Search Skill:** Parses free-text queries into structured filters (e.g., city, price, beds) and executes them against the active listings table.
- **Market Stats Skill:** Aggregates historical transaction data to provide trends, average days on market, and list-to-close ratios.
- **Recommendation Skill:** Generates hybrid similarity scores (combining structured SQL filters and vector embeddings) to surface similar properties, validating list prices against recent comps.
- **RAG Skill:** Answers conceptual questions regarding real estate terminology and MLS field definitions using indexed source documents.
- **Email Draft Skill:** Composes formatted property or market summaries for email delivery.

---

## 4. Data Layer

The system connects to a local MySQL schema.

* **`rets_property`:** The active listing database containing 130+ fields, used for live search and discovery. It features a `FULLTEXT` index on listing remarks to support semantic vector search.
* **`california_sold`:** The historical comps table containing 46 fields, utilized for market analytics, trend validation, and price modeling.

See [Section 15](#15-data-notes) for what the local copy of the data actually contains. Week 6 adds a third table, `listing_embeddings` ([Section 7](#7-week-6-embeddings--semantic-search)), and Week 8 a fourth, `knowledge_chunks` ([Section 9](#9-week-8-rag-knowledge-assistant)). Week 11 adds `email_drafts` and `saved_searches` ([Section 12](#12-week-11-email-agents--safety-guardrails)).

---

## Summary

At a high level, OpenClaw takes the user's request from a conversation channel that holds the session (WhatsApp, in our case) and hands it to the Orchestrator. The Orchestrator activates the appropriate skill, which supplies the context and tools needed to query the database. The results are saved in session memory and used to answer the query, and the answer goes back to the user through the same channel.

---

## 5. Current Implementation (Weeks 2–11)

Sections 1–4 describe the target design. This section describes what is built today.

### Request flow

```text
message text + userId
      │
      ▼
WhatsApp: idx_assistant ──► handleWhatsAppMessage()                       (Week 10, Section 11)
      │  help menu / start over answered here; everything else ↓; reply formatted for WhatsApp
      ▼
src/index.ts  route(text, userId) ──► orchestrate()                      (Week 9, Section 10)
      │  (in OpenClaw, the model can also call a specialist tool directly)
      ▼
planTasks(): split into clauses, classify each (first match wins)
      │
      ├── isEmailRequest?           ──► emailAgent()            (Week 11: drafts only, Section 12)
      │                                  └── the data for the email, email_drafts, saved_searches
      ├── isKnowledgeQuestion?      ──► knowledgeAgent()        (Week 8)
      │                                  └── question embedding (Ollama/Gemini), knowledge_chunks
      ├── isMarketQuestion?         ──► marketStatsAgent()      (Week 5)
      │                                  └── california_sold, rets_property (inventory)
      ├── isRecommendationQuery?    ──► recommendationAgent()   (Week 7)
      │                                  └── session lastResults, rets_property,
      │                                      listing_embeddings, california_sold (comps)
      ├── search + isSemanticQuery? ──► semanticSearchAgent()   (Week 6)
      │                                  └── query embedding (Ollama/Gemini), listing_embeddings, rets_property
      └── search criteria           ──► propertySearchAgent()   (Weeks 2–4)
                                         └── rets_property
      │
      ▼  one agent → its AgentResult unchanged
      ▼  several → run in parallel, shared city, merged AgentResult (intent "mixed")
AgentResult { status, intent, response, data? }
```

In OpenClaw, the model either sends the whole message to the orchestrator (`idx_assistant`) or calls a specialist tool directly when it can fill in structured details (see [Section 13](#13-openclaw-integration)). `route()` is the same orchestrator, for tests and local scripts. Sending an email never goes through this path: only the approval-gated `idx_email_send` tool sends (Section 12).

Every agent lives in its own folder under `src/agents/` and follows the same three layers: **parse** free text into a typed filter object (`parser.ts`), **query** MySQL with parameterized SQL (`queries.ts`), then **format** the result for WhatsApp (`agent.ts`). Every agent returns the same `AgentResult` type (`src/types.ts`):

| Field | Meaning |
|---|---|
| `status` | `success`, `needs_input` (asked a follow-up), `empty` (nothing matched), `not_ready` (e.g. no embeddings yet), `pending_approval` (an email draft is waiting for the user), `error` |
| `intent` | `property_search`, `market_stats`, `semantic_search`, `recommendation`, `knowledge`, `email`, `help` (the WhatsApp menu), or `mixed` (the orchestrator merged several) |
| `response` | ready-to-send WhatsApp text |
| `data` | structured payload, so other agents and the orchestrator can reuse results without re-querying |

Shared code lives outside the agent folders: `db/` (connection pool, and `listingFilters.ts`, the one place filters become SQL over `rets_property`), `embeddings/`, `memory/`, `utils/format.ts`, and `config.ts` (every environment setting).

### Code map

| File | Week | Responsibility |
|---|---|---|
| `src/index.ts` | — | `route(text, userId)` → the orchestrator |
| `src/agents/email/agent.ts` | 11 | `emailAgent()`: recipient, which email, compose, draft + WhatsApp preview; `previewText()`. Never sends |
| `src/agents/email/intent.ts` | 11 | `isEmailRequest()`, `emailKind()`, `SEND_DRAFT`, `CANCEL_DRAFT` |
| `src/agents/email/compose.ts` | 11 | `composeMarketReport()`, `composeListingAlert()`, `saveSearch()`, `composePropertySummary()`, `composeRecommendationDigest()` |
| `src/agents/email/templates.ts` | 11 | `marketReportEmail()`, `listingAlertEmail()`, `propertySummaryEmail()`, `recommendationDigestEmail()` |
| `src/agents/email/html.ts` | 11 | `esc()`, `safeUrl()`, `parsePhotoUrls()`, `layout()` and table/card blocks |
| `src/agents/email/send.ts` | 11 | `draftEmail()` (step 1), `sendApprovedEmail()` (step 2, every send-time check), `discardDraft()` |
| `src/agents/email/approval.ts` | 11 | Approval tokens: `requestApproval()` (the gate stores a token's hash), `verifyApproval()` (send time), `recordDecision()` (👎/timeout voids it) |
| `src/agents/email/guard.ts` | 11 | `validateRecipient()`, `checkContent()`, `contentHash()`, `checkSendable()`, `checkRateLimit()`, `redactSecrets()` |
| `src/agents/email/store.ts` | 11 | `email_drafts` / `saved_searches` (MySQL) and in-memory stores for tests; `claim()` stops double sends |
| `src/agents/email/transport.ts` | 11 | `getTransport()`: Gmail via nodemailer, or the local `outbox/` |
| `src/whatsapp/handler.ts` | 10 | `handleWhatsAppMessage()`, `onWhatsAppMessage()`: help menu, start over, formatting, friendly errors |
| `src/whatsapp/format.ts` | 10 | `formatForWhatsApp()`, `fitForWhatsApp()`, `listingCard()`, `forOpenClawMarkdown()`, `whatsAppIssues()` |
| `src/orchestrator/plan.ts` | 9 | `splitClauses()`, `classify()`, `planTasks()` |
| `src/orchestrator/orchestrate.ts` | 9 | `orchestrate()`, `AGENTS`, `cityIn()`, `combinedStatus()`, `combineResults()` |
| `src/config.ts` | — | All environment settings, read once from `.env` |
| `src/types.ts` | — | `AgentResult`, `AgentStatus`, `AgentIntent` |
| `src/db/connection.ts` | 3 | mysql2 connection pool; `query<T>(sql, params)` |
| `src/db/listingFilters.ts` | 3/6 | `activeListingWhere()`: filters → SQL over active `rets_property` listings |
| `src/memory/session.ts` | 4 | In-memory per-user `UserSession` |
| `src/utils/format.ts` | — | `fmtPrice`, `fmtMoney`, `fmtPct`, `fmtInt`, `fmtMonth`, `fmtDate` |
| `src/agents/propertySearch/parser.ts` | 2 | `parsePropertyQuery()`, `extractCity()` |
| `src/agents/propertySearch/queries.ts` | 3 | `searchActiveListings()` (≤ 50 rows); `getSoldComps()` (anchored on the data's latest close date) |
| `src/agents/propertySearch/agent.ts` | 4 | `propertySearchAgent()`: session merge, follow-ups, property cards |
| `src/agents/marketStats/parser.ts` | 5 | `isMarketQuestion()`, `parseMarketQuery()` |
| `src/agents/marketStats/queries.ts` | 5 | Market analytics SQL; `getMarketReport()` |
| `src/agents/marketStats/agent.ts` | 5 | `marketStatsAgent()`, WhatsApp formatting, `marketRead()` |
| `src/agents/semanticSearch/intent.ts` | 6 | `isSemanticQuery()` |
| `src/agents/semanticSearch/search.ts` | 6 | `semanticSearch()`, `candidateIds()`, reusable `rankBySimilarity()`, `fetchListings()` |
| `src/agents/semanticSearch/agent.ts` | 6 | `semanticSearchAgent()`: cards + session results |
| `src/embeddings/client.ts` | 6 | The embedding API the agents use: `embedBatch()`, `embedQuery()`, task prefixes, normalization; picks the provider from `EMBED_PROVIDER` |
| `src/embeddings/gemini.ts` | 6 | Gemini `batchEmbedContents` client: rate limiting, 429 retries, daily-quota stop |
| `src/embeddings/ollama.ts` | 6 | Local embeddings through Ollama's `/api/embed` (EmbeddingGemma 2) |
| `src/embeddings/listingText.ts` | 6 | `buildListingText()`; `textHash()` for change detection |
| `src/embeddings/store.ts` | 6 | `listing_embeddings` table, upserts, in-memory `VectorIndex` |
| `src/embeddings/vectorMath.ts` | 6 | normalize, dot product, float32 ⇄ BLOB, top-k |
| `src/agents/recommendation/intent.ts` | 7 | `isRecommendationQuery()`, `referencedPosition()`, `resolveListingReference()`, `ADDRESS` |
| `src/agents/recommendation/scoring.ts` | 7 | `similarityScore()`, `priceScore()`, `sqftScore()`: the hybrid 60 + 40 score |
| `src/agents/recommendation/queries.ts` | 7 | `getListing()`, `findListingByAddress()`, `getCandidates()`, `validateWithComps()` |
| `src/agents/recommendation/agent.ts` | 7 | `recommendationAgent()`, `compVerdict()`, `formatRecommendations()` |
| `src/agents/knowledge/chunker.ts` | 8 | `splitSections()`, `packLines()`, `chunkDocument()`, the handbook's `chunkText()` |
| `src/agents/knowledge/sources.ts` | 8 | `loadKnowledgeDocs()`: `knowledge/**/*.md` + `docs/market_reports/*.md`, frontmatter title/source |
| `src/agents/knowledge/store.ts` | 8 | `knowledge_chunks` table, upserts, stale-chunk cleanup, cached `loadKnowledgeIndex()` |
| `src/agents/knowledge/retrieve.ts` | 8 | `retrieve()`, `exactTerms()`, `keywordBoost()` |
| `src/agents/knowledge/intent.ts` | 8 | `isKnowledgeQuestion()` |
| `src/agents/knowledge/agent.ts` | 8 | `knowledgeAgent()`, `formatKnowledge()` |
| `src/scripts/buildKnowledgeIndex.ts` | 8 | Knowledge indexer (`npm run index:knowledge`), writes the live column list |
| `src/scripts/convertTrestleDocs.ts` | 8 | Trestle Property field page → Markdown (`npm run convert:trestle`) |
| `src/scripts/buildListingEmbeddings.ts` | 6 | Resumable indexer (`npm run embed:listings`) |
| `src/scripts/exportMarketReports.ts` | 5→8 | Per-city Markdown summaries for RAG indexing |
| `openclaw-plugin/index.ts` | — | OpenClaw tool plugin: five specialist tools plus `idx_assistant` (the WhatsApp handler → orchestrator) |
| `openclaw-plugin/openclaw.plugin.json` | — | Plugin manifest: tool contracts, bundled skill |
| `openclaw-plugin/skills/idx-real-estate/SKILL.md` | — | Instructions for OpenClaw's agent: which tool, how to answer |
| `test/unit/*.test.ts` | — | `npm test`: no database or API key |
| `test/integration/*.test.ts` | — | `npm run test:db`, `npm run test:semantic`, `npm run test:rag`, `npm run test:whatsapp` |

### Sessions

`session.ts` holds one `UserSession` per `userId` in a `Map`. It stores the accumulated property filters, `lastResults` (the last listings shown, written by property search and semantic search), and `conversationStep`. State lives in memory, so it resets when the process restarts. The Week 5 market agent reads the session's `city` to answer follow-ups like *"how's the market there?"*, but never writes to the session. The Week 6 semantic agent reads `city` too, and writes `lastResults` (and `city`, when the query names one) so the Week 7 recommendation engine can find listings similar to one the user just saw. The Week 7 agent reads `lastResults` to resolve "#2", then replaces it with its own recommendations so references chain. The Week 8 knowledge agent is stateless: definitions don't depend on the conversation. The Week 9 orchestrator keeps no state of its own; the agents it runs use the same session as when called directly, so a search started in a mixed message continues with the next message. The Week 11 email agent reads the search filters (for alerts) and `lastResults` ("email me #2"), and writes `email` (the address to reuse) and `pendingEmail` (a request waiting for an address). Drafts themselves live in MySQL, not the session, so they survive a restart.

---

## 6. Week 5: Market Statistics Agent

### Goal

Answer market questions (*"Is now a good time to buy in San Diego?"*, *"What is the average price per sq ft in Pasadena?"*) with data-backed summaries from `california_sold`: median price, days on market, list-to-close ratio, and a monthly trend for any California city.

### Pipeline

```text
"Median price for condos in Irvine over the last 6 months"
      │
      ▼ marketStats/parser.ts  parseMarketQuery()
{ city: "Irvine", zip: null, subType: "Condominium", months: 6 }
      │
      ▼ marketStats/queries.ts  getMarketReport()   (runs these in parallel)
  getMarketSummary(current window)   ─┐
  getMarketSummary(prior-year window) ├─ california_sold
  getMonthlyTrend(current window)    ─┘
  getActiveInventory()               ─── rets_property
      │
      ▼ marketStats/agent.ts  formatReportForWhatsApp() + marketRead()
📊 Irvine · Condos — Market Snapshot ...
```

- **Location fallback:** if the message has no city or ZIP, the agent uses the city in the user's search session. If there's still none, it returns a leaderboard of the 10 busiest cities (`getCityLeaderboard()`).
- **Edge cases:** unknown locations get a "check the spelling" reply, and windows with fewer than 10 sales get a small-sample warning.

### Metrics

| Metric | Definition |
|---|---|
| Median / average close price | `ClosePrice`; median is the headline because a few luxury sales skew the average |
| Price per sq ft | `ClosePrice / LivingArea`, only where `LivingArea >= 200` |
| Days on market (DOM) | `DaysOnMarket`, median and average (negative values excluded) |
| List-to-close ratio | `ClosePrice / ListPrice` × 100; above 100% means homes sell over asking |
| Original-list-to-close | `ClosePrice / OriginalListPrice` × 100; captures price cuts before the sale |
| % sold at/above list | Share of sales with `ClosePrice >= ListPrice` |
| Months of supply | Active `rets_property` listings ÷ average monthly sales in the window |
| Monthly trend | Per-month sales, median and average price, $/sqft, DOM, list-to-close, and month-over-month change in median price |
| YoY | Same metrics vs. the same window one year earlier (only when the data covers it) |

Ratios outside 0.5–1.5 are treated as data-entry errors and excluded. This handles rows where, for example, `ListPrice = 1`.

### Key design decisions

1. **Windows end at the latest close date in the data, not on `CURDATE()`.** `california_sold` is a static snapshot, so "last 12 months from today" would return nothing once the data ages. The window ends at the latest residential `CloseDate` up to today; dates after today are typos and are ignored. `MARKET_ANCHOR_DATE` in `.env` can pin the end date.
2. **The report knows how much data the window actually covers.** If the requested window starts before the data does, the report:
   - shows the real date range in the header
   - computes months of supply from the months actually covered
   - hides YoY when no full prior year exists, and shows the change between the first and last full months instead
3. **Partial months are flagged.** A month that is only partly inside the window or the data is marked *(partial)* and gets no month-over-month %. Half a month of sales isn't comparable to a full one.
4. **Medians are computed with window functions.** MySQL has no `MEDIAN()`, so each median ranks rows with `ROW_NUMBER() OVER (ORDER BY v)` and averages the middle one or two. Per-month medians do the same with `PARTITION BY` month. This requires MySQL 8.0+.
5. **Dates are compared as strings.** `CloseDate` is a `VARCHAR` in `YYYY-MM-DD` format, which sorts correctly as text, so window filters compare strings directly.
6. **The market read is explainable.** Three signals each vote seller (+1) or buyer (−1):
   - list-to-close ≥ 100% votes seller; ≤ 97% votes buyer
   - median DOM ≤ 21 days votes seller; ≥ 45 days votes buyer
   - months of supply < 3 votes seller; > 6 votes buyer

   The sum maps to Seller's / Leaning seller's / Balanced / Leaning buyer's / Buyer's market, and only the reasons that agree with the label are shown.

### Report object

`getMarketReport()` returns a `MarketReport` with these fields:
- `filters` and `window`
- `coverage` (data start, months covered, whether the window was truncated, whether YoY is available)
- `current` and `priorYear` summaries, plus `yoy` and `window_change`
- `trend`, a list of `TrendPoint`
- `inventory`

The agent returns it as `data`, so later weeks can reuse it:
- **Week 7:** comp validation uses the same `california_sold` patterns.
- **Week 8:** `npm run export:market` turns reports into Markdown for RAG.
- **Week 9:** the orchestrator calls `marketStatsAgent` for market and mixed-intent questions.
- **Week 11:** the weekly market report email.

### Testing

- `npm test` (`test/unit/marketParser.test.ts`) runs 19 checks on parsing and intent detection; no database needed.
- `npm run test:db` (`test/integration/marketStats.test.ts`) runs live against MySQL:
  - six sample questions, covering city, ZIP, condo filter, no location, and unknown city
  - sanity checks on the numbers
  - a cross-check of the SQL median against one computed in TypeScript
  - checks that the trend matches the covered months, YoY is suppressed without a prior year, months of supply is right, and partial months have no %
  - routing checks through `route()`

---

## 7. Week 6: Embeddings & Semantic Search

### Goal

Go beyond keyword filters: a query like *"charming craftsman with mountain views and character"* should find matching listings even when no listing uses those exact words. Deliverable: a skill that takes a free-text description and returns the **top 5 most similar active listings** from `rets_property`, ranked by embedding cosine similarity.

### Design

```text
INDEXING (once, offline)                          SEARCH (every query)
──────────────────────────                        ─────────────────────────────
rets_property (Active)                            "charming craftsman with mountain views"
   │ buildListingText()                               │ parsePropertyQuery() → hard filters
   ▼                                                  │   (city, max price, beds, baths, sqft, type)
"Single Family Residence in Pasadena, CA.             │ embedQuery() ── 1 embedding call
 3 beds, 2 baths, 1850 sq ft, built 1924.             ▼
 Price $1,495,000. Style: Craftsman. ..."         query vector (768-d, normalized)
   │ embedBatch() ── Ollama or Gemini                 │ candidateIds() ── SQL over rets_property
   ▼                                                  ▼
listing_embeddings (MySQL BLOBs)  ── load ──►     in-memory VectorIndex ── dot products ── top 5
                                                      │ fetchListings()
                                                      ▼
                                                  WhatsApp cards + session.lastResults
```

**Why embed listings once instead of per query** (the handbook's sample code embeds on the fly):
- Each search costs one API call instead of thousands.
- Search latency is one call plus milliseconds of math.
- Week 7 reuses the same stored vectors to find listings similar to a given listing.

### Model and settings

| Setting | Value | Why |
|---|---|---|
| Model | `embeddinggemma-2:270m` via Ollama (default in this setup), or `gemini-embedding-2` | See [Embedding providers](#embedding-providers-gemini-api-vs-local-embeddinggemma) below |
| Dimensions | 768 | One of Google's recommended sizes; 4× smaller than the 3072 default, with little quality loss |
| Task format | documents `title: <type in city> \| text: <listing>`; queries `task: search result \| query: <text>` | Both models take the task as a text prefix instead of a `task_type` field |
| Normalization | Every vector is L2-normalized | Cosine similarity becomes a plain dot product |

All of these are configurable in `.env` (`EMBED_PROVIDER`, `OLLAMA_EMBED_MODEL`, `GEMINI_EMBED_MODEL`, `EMBED_DIMS`). Vectors are tagged with model and dims, and search only loads the current model's vectors, so switching never mixes incompatible vectors.

### What gets embedded

`buildListingText()` combines the handbook's structured fields (type, city, beds, baths, sqft, year built, price) with the descriptive ones (`ArchitecturalStyle`, `View`, private pool, `AssociationAmenities`, `SubdivisionName`), then appends `L_Remarks`. Remarks are cleaned of HTML and entities and capped at 1,000 characters, cut at a sentence boundary when possible; the average is about 1,300. The cap keeps the full index around 15M tokens, and the opening of a listing description is usually the most descriptive part.

### Storage

MySQL 8.4 has no vector column type, so `listing_embeddings` stores each vector as a `MEDIUMBLOB` of float32s:

| Column | Notes |
|---|---|
| `L_ListingID` | Copies `rets_property.L_ListingID`'s exact type and collation, so joins never fail |
| `model`, `dims` | Which embedding space the vector belongs to. The primary key is `(L_ListingID, model, dims)`, so one listing can have a Gemini vector and a Gemma vector side by side |
| `text_hash` | SHA-1 of the embedded text; unchanged listings are skipped on re-runs |
| `embedding` | 768 × 4 bytes ≈ 3 KB |

At search time, all vectors for the current model load into one flat `Float32Array`: 55K × 768 ≈ 170 MB, loaded in pages of 5,000. Scoring all of them takes tens of milliseconds, so a separate vector database isn't needed at this scale. The index reloads automatically when the row count changes, e.g. while the indexer is still running.

### Hybrid filtering

Pure semantic search ignores hard limits: a "$500K" in the query only nudges the vector. So before ranking, the Week 2 parser extracts city, max price, beds, baths, sqft and type, and SQL narrows the candidates to active listings that satisfy them. Two details:
- **City check:** the parsed city is checked against the actual `L_City` values, so a phrase like "in the hills" isn't treated as a city.
- **Left to the embedding:** pool and view are not hard filters, because the remarks describe them better than the Y/N flags.

### Indexer (`npm run embed:listings`)

- **Resumable:** every batch is upserted as soon as it returns, and Ctrl-C finishes the current batch first. Re-running skips listings whose text hash is unchanged for the current model and dims.
- **Gemini pacing:** a sliding-window limiter keeps requests under `EMBED_TPM` tokens and `EMBED_RPM` requests per minute (defaults 25,000 and 90). Batches are sized to half the per-minute token budget, at most 100 listings each. 429s are retried after the delay Gemini suggests (`RetryInfo`), otherwise with exponential backoff; the daily quota raises `DailyQuotaError` and the run stops cleanly.
- **Ollama:** no limiter; batches of 64.
- **Flags:** `--dry-run` (counts, estimate, sample text), `--city` (repeatable), `--limit`, `--max-chars`, `--force`.

### Embedding providers: Gemini API vs. local EmbeddingGemma

The binding Gemini free-tier limit turned out to be requests per day, not tokens per minute: Gemini Embedding 2 allows 1,000 requests per day, and each listing inside a batch call counts as one (indexing the ~750 Week 8 chunks showed up as 769/1,000 for that day). The full ~55K listings would have taken about 55 days, or a paid key.

So `src/embeddings/client.ts` puts both providers behind one API, chosen by `EMBED_PROVIDER`:

| | `gemini` | `ollama` |
|---|---|---|
| Model | `gemini-embedding-2` (API) | `embeddinggemma-2:270m` (Google's open model, Apache 2.0), local |
| Limits | ~1,000 embeddings/day on the free tier | none |
| Full index (55,209 listings) | ~55 days | **~25 minutes** (Apple Silicon Mac) |
| Question lookup | ~200–400 ms (network) | ~20 ms |
| Must be running | — | Ollama, whenever the agents embed a question |

Both models use the same task-prefix format (`title: … | text: …`, `task: … | query: …`) and are Matryoshka-trained, so the client truncates to `EMBED_DIMS` (768) and re-normalizes either way. Implementation notes:

- **Separate embedding spaces.** A Gemini vector and a Gemma vector can't be compared, so the question and the listings must come from the same model. Every stored vector records `model` and `dims`; both tables' primary keys include them (`(L_ListingID, model, dims)`, `(chunk_id, model, dims)`), so both sets coexist and switching back needs no re-embedding. The first indexer run after the change migrates older one-column keys automatically.
- **Read at call time.** The provider and model are read from `config` on every call, not once at import. OpenClaw loads the project `.env` after importing the plugin, so an import-time constant would have kept using Gemini after the switch.
- **Clear failures.** If Ollama isn't running, semantic search and knowledge questions return `not_ready` with "open the Ollama app or run `ollama serve`"; a missing model names the `ollama pull` command.

**Comparison on the project's own tests** (Gemini numbers from before the switch, when only 1,156 listings were embedded with Gemini; Gemma had all 55,209):

| Test | Gemini | EmbeddingGemma 2 |
|---|---|---|
| RAG "What does DOM mean?" (top score, gap to #2) | 0.909 (0.13) | 0.934 (0.12) |
| RAG "What is a list-to-close ratio?" | 0.987 (0.20) | 0.969 (0.13) |
| RAG "What is LM_Int2_3?" | 0.647 | 0.712 |
| Semantic "charming craftsman with mountain views" | 2 of top 3 described as craftsman | top 5 are mountain homes, none says craftsman |
| Semantic "cozy beach cottage close to the ocean" | 2 of 5 coastal cottages | all 5 coastal, 3 literally "beach/coastal cottage" |
| Semantic "modern home, open floor plan, big backyard" | modern homes, few mention a yard | open-concept homes with "giant backyard" |
| Recommendations for 15 Brookfield, Irvine (match scores) | 60, 52, 52, 45, 45 (Irvine not embedded) | 97, 88, 88, 83, 83 |

Every RAG question retrieved the right section first with both models. Gemini weighs a specific style word ("craftsman") more; EmbeddingGemma did as well or better on the other queries, though part of that is coverage (it searched 48× more listings). Given the free, complete index, the project uses EmbeddingGemma by default.

### Routing

`isSemanticQuery()` strips everything the structured parser understands, plus filler words. That covers city, prices and numbers, beds/baths, sqft, property type, pool/view, and words like "find", "homes", "under". If two or more descriptive words remain, the query goes to semantic search:

| Message | Leftover words | Route |
|---|---|---|
| charming craftsman with mountain views and character | charming, craftsman, mountain, character | semantic |
| 3-bedroom condos in Irvine under $1.5M with a pool | (none) | structured |
| my maximum budget is 900k | (none) | structured |

Phrases like "similar to" or "vibe", and a `semantic:` prefix, force semantic search. Market questions are checked first. The Week 9 orchestrator will replace this heuristic with proper intent classification.

### Testing

- `npm test` (`test/unit/semantic.test.ts`) runs without a database or API key: routing cases, vector math (normalization, BLOB round-trip, unaligned buffers, top-k), listing-text building and hashing, and a **golden-hash guard**: the embedded text for a fixed sample listing must hash to a known value. If a code change alters the embedded text, this test fails before the indexer would silently re-embed everything.
- `npm run test:semantic` (`test/integration/semanticSearch.test.ts`) runs live:
  - four descriptive queries, including the handbook example
  - top-5 count, results sorted by similarity, similarities in range
  - hard filters respected (Pasadena, ≤ $2M)
  - re-embedding a stored listing reproduces its vector, and that listing finds itself in the top 3
  - routing across all three agents
- `npm test` (`test/unit/embeddings.test.ts`) covers the provider switch without Ollama or a key, using a fake Ollama server: provider and model settings (read per call, so a later `.env` applies), task prefixes for both models, one `/api/embed` request per batch with prefixed inputs, truncation to 768 dims and re-normalization, "Ollama isn't reachable" and "model not pulled" errors, a wrong vector count, and the Gemini request format.
- Before release, the indexer and search were also run against SQLite with a mock Gemini endpoint. That covered the request format, 429 retry, daily-quota stop, resume, skipping unchanged listings, `--force`, and filter handling.

---

## 8. Week 7: Recommendation Engine

### Goal

Handbook Week 7: given a listing the user is interested in, recommend similar active listings using a hybrid score (structured attributes plus description similarity), and check each against recent sold comps. Typical messages: *"more like #2"*, *"similar to the second one"*, *"homes like 59 Fox Hollow"*.

### Pipeline

```text
"more like #2"
   │  intent.ts      which listing? resultNumber hint → address in the last results → "#2"/"second"/"last"
   │                 → "this/that/it" when one listing was shown → address lookup in rets_property
   ▼
target listing
   │  queries.ts     getCandidates(): active, within ±$300K, closest price first (≤ 300)
   │                 same city first; widen to all cities if fewer than 5
   ▼
candidates
   │  agent.ts       Week 6 vector index: if the target is embedded, prefer embedded candidates
   │  scoring.ts     similarityScore(target, candidate, cosine) → total 0–100
   ▼
top 5
   │  queries.ts     validateWithComps(): same-city residential sales, ±20% sqft, last 6 months of data
   ▼
WhatsApp reply + session.lastResults = the 5 recommendations
```

### Score

| Part | Points | Rule |
|---|---|---|
| Price | 20 | difference under $50K → 20, under $150K → 12, under $300K → 5 |
| Bedrooms | 15 | same count |
| City | 15 | same city |
| Size | 10 | difference under 300 sqft → 10, under 700 sqft → 5; unknown size → 0 |
| Description | 40 | cosine similarity of the two listings' Week 6 embeddings × 40 |

The structured part (max 60) catches what a buyer filters on; the semantic part (max 40) catches style and features ("craftsman", "updated kitchen") that columns don't. When the target isn't embedded yet, the semantic part is skipped and the reply says so, so scores top out at 60. When it is embedded, candidates that aren't embedded are dropped (if at least 5 embedded ones remain), so they aren't ranked out of 100 on only 60 points.

### Comp validation

For each recommendation: average close price per sqft of residential sales in the same city with living area within ±20% of the listing's, over the 6 months ending on the data's latest close date (the same anchor as Week 5, since the dataset ends Sep 2026). Comp price = that $/sqft × the listing's sqft. The reply says "X% below comps", "in line with comps" (within ±5%) or "X% above comps", or "too few comparable sales" when there are fewer than 3. Rows under 200 sqft are left out of the $/sqft average to avoid data-entry outliers.

### Design decisions

- **Reuse, don't duplicate.** The agent uses the Week 6 vector index and cosine, the Week 5 anchor date, and the session `lastResults` that property search and semantic search already write.
- **Pure parts are testable.** `intent.ts` and `scoring.ts` have no database access, so the unit tests cover reference resolution and every scoring band.
- **The model can point at a listing.** `idx_recommend` takes `resultNumber`, `address` or `listingId`, so the model doesn't have to phrase the reference in a way the regexes understand.
- **Parameterized SQL.** Every value goes in as a `?` placeholder; mysql2 sends values separately from the SQL text, so user input can never change the query.

### Proof (WhatsApp)

After `/new`: *"3-bedroom homes in Irvine under $1.5M"*, then *"more like #2"* returned five similar Irvine listings, each with a match score and comp verdict. (Screenshot taken before the reply prefix was turned off; see [Section 13](#13-openclaw-integration).)

<img src="docs/images/week7-whatsapp-recommendations.png" alt="WhatsApp: Irvine search, then 'more like #2' with five scored, comp-checked recommendations" width="420">

Scores here range 45–60 because the Irvine listings weren't embedded yet: only the structured 60 points applied.

### Testing

- `npm test` (`test/unit/recommendation.test.ts`): price and size bands; a near-identical listing scores 60 + 40 × similarity; no embedding → semantic 0; detection ("more like #2" yes, a description with "similar to" goes to semantic search); positions (#2, number 3, first, last); reference resolution by position, address, hint and "this one"; comp verdict wording.
- `npm run test:db` (`test/integration/recommendation.test.ts`), against MySQL:
  - search, then "more like #2": picks the 2nd listing shown and returns 5 recommendations, sorted by score, within $300K, never the listing itself
  - the comp check is internally consistent (comp price, delta)
  - no listing to compare → `needs_input`
  - the router sends "more like #2" to the recommendation agent

---

## 9. Week 8: RAG Knowledge Assistant

### Goal

Handbook Week 8: answer questions about real estate concepts, MLS field definitions and market terminology from authoritative documents instead of the model's memory. The deliverable questions: *"What does DOM mean?"*, *"What columns are in california_sold?"*, *"What is a list-to-close ratio?"*

### Sources

| Document | What it covers | Where it comes from |
|---|---|---|
| `knowledge/glossary.md` | ~60 terms: DOM, list-to-close ratio, months of supply, comps, escrow, cap rate, RESO, … | Written for this project in place of the Real Estate Data Analyst Primer, which isn't publicly available. Ratio definitions match how the Week 5 agent computes them. |
| `knowledge/schema_reference.md` | Both tables' columns, including IDX legacy names (`L_SystemPrice`, `LM_Int2_3`, …) | The handbook's Data Schema Reference (pages 4–6), the "fourth source" it recommends |
| `knowledge/generated/trestle_property_fields.md` | 637 RESO field definitions; fields that are also our columns are marked | Trestle's Property metadata page, converted by `npm run convert:trestle` |
| `knowledge/generated/live_schema.md` | The exact columns and types of both tables | `information_schema`, written on every `npm run index:knowledge` |
| `docs/market_reports/*.md` | Per-city market summaries | Week 5, via `npm run export:market` |

Each file can start with frontmatter (`title`, `source`); the source is shown with every answer. `knowledge/raw/` (downloads) and `knowledge/generated/` are git-ignored and rebuilt by the commands above.

### Pipeline

```text
Indexing (npm run index:knowledge)
  documents ─► splitSections()  one section per heading, with its heading path
            ─► packLines()      ~600-char chunks, ~100-char overlap, whole lines,
                                table header repeated in every table chunk
            ─► embedding ("title: <heading path> | text: <chunk>"), same model as the listings
            ─► knowledge_chunks (chunk text, full section text, source, vector)
               only new/changed chunks are embedded (text hash); removed ones are deleted

Answering ("What does DOM mean?")
  question ─► embedding ("task: question answering | query: …")
           ─► cosine vs every chunk + keywordBoost()
           ─► best chunk per section → top 4 sections (≤ 9,000 chars)
           ─► idx_knowledge result: passages + sources + "answer only from these"
           ─► OpenClaw's model writes a short answer with a "Source:" line
```

### Design decisions

- **Chunk by headings, not by character count.** The handbook's chunker cuts every 600 characters, which can split a definition or a table row. Splitting at headings first makes each glossary term and each Trestle field its own section; packing whole lines keeps table rows intact.
- **Return whole sections ("small-to-big").** Small chunks match precisely, but the model gets the chunk's full section. The `california_sold` column table spans four chunks; a top-4 search over chunks alone could return a partial column list. Each chunk stores its section's text (up to 4,000 characters), and results are grouped by section.
- **Exact-term boost.** Embeddings capture meaning but handle rare identifiers poorly: `LM_Int2_3` means nothing to the model. A chunk gets +0.15 when the question contains its topic (its last heading) or an identifier/acronym in its heading, +0.05 when the term is only in its text, capped at +0.3, so it can lift a chunk but not beat a much better meaning match.
- **Question-answering embeddings.** Questions use the question-answering task prefix (`embeddings/client.ts`), documents use the title + text format with the heading path as the title. Both embedding models support these prefixes.
- **No second LLM call.** The handbook's `rag_answer()` sends the context to a separate chat model. In OpenClaw the tool's caller already is an LLM, so the tool returns the passages with knowledge-specific guidance: answer only from them, cite the source, and say the knowledge base doesn't cover it otherwise. That saves a model call per question (and free-tier quota).
- **Routing.** "What does DOM mean?" contains market words the Week 5 parser matches, so the router (since Week 9, `classify()`) checks `isKnowledgeQuestion()` first. A definition-style question that names a place ("What is a good time to buy in San Diego?") still goes to market stats. In OpenClaw, the skill draws the line: concepts → `idx_knowledge`, a place's numbers → `idx_market_stats`.
- **Small index, kept in memory.** About 750 chunks. They're loaded once and reloaded only when a cheap `COUNT(*)`/`MAX(updated_at)` check shows the indexer changed the table.

### Results

`npm run test:rag` on real Gemini embeddings (top score and runner-up). After the switch to local EmbeddingGemma, the same questions retrieved the same top sections (see [Section 7](#7-week-6-embeddings--semantic-search) for both sets of scores).

| Question | Top section | Score | Next |
|---|---|---|---|
| What does DOM mean? | Glossary › Days on Market (DOM) | 0.909 | 0.775 (CDOM) |
| What columns are in california_sold? | Live MySQL Schema › california_sold columns | 0.976 | 0.975 (Schema Reference › california_sold) |
| What is a list-to-close ratio? | Glossary › List-to-Close Ratio | 0.987 | 0.783 |
| What is escrow? | Glossary › Escrow | 0.966 | 0.733 |
| What is LM_Int2_3? | Schema Reference › rets_property | 0.647 | 0.643 (legacy field names) |

The legacy field name scores lowest and its top results are close together, as expected for an identifier with no meaning to the embedding model; the right sections still come first, helped by the keyword boost.

### Proof (WhatsApp)

The three handbook questions over WhatsApp. Answers are short, grounded in the passages and end with a source. The column answer lists 46 columns, from the live schema rather than the handbook's partial table.

<img src="docs/images/week8-whatsapp-knowledge.png" alt="WhatsApp: the three handbook RAG questions answered with sources" width="640">

### Testing

- `npm test` (`test/unit/knowledge.test.ts`): the handbook chunker's sizes and overlap; heading paths; whole table rows and repeated headers; every `california_sold` column present in each of its chunks' section text; frontmatter; the repo's documents load (raw downloads skipped); exact-term extraction and boost; knowledge-question detection (definitions and schema yes, place-specific market questions and searches no); source formatting.
- `npm run test:rag` (`test/integration/knowledge.test.ts`), against MySQL + the embedding provider: the three handbook questions retrieve the right sections, a legacy field name is explained, results are sorted and cite sources, and the router separates definitions from market questions.

### Operational note: Gemini rate limits

The first WhatsApp test failed with `429 RESOURCE_EXHAUSTED` from `gemini-3.5-flash-lite`: its 250K tokens-per-minute free-tier limit was exceeded. Every model call resends OpenClaw's system prompt, the skill and all tool definitions (about 14K tokens per call, judging by the fallback's usage), and a message takes at least two calls (choose a tool, then answer), so retries and resent messages add up quickly. The Gemma 4 31B fallback has a 16K tokens-per-minute limit, which barely fits one call. Waiting a minute and sending the message once worked. The knowledge tool itself only adds one embedding call per question, on a separate quota (and none at all once embeddings moved to local Ollama).

**Root cause, found later (Dec 12).** The repeated 429s weren't from normal traffic. `/context detail` showed a WhatsApp turn is about 14K tokens, yet AI Studio showed a single Flash Lite request of ~247K tokens. `openclaw sessions list` and the gateway log traced it to `agent:coordinator:main`, the old shared session from before `dmScope per-channel-peer` (281K tokens, 5,187 messages). On every gateway restart, OpenClaw's restart recovery tried to resume it, needed a 383K-token prompt, and first asked Flash Lite to summarize the history. That ~247K-token request used up the minute's quota and could never fully succeed under the 250K-tokens-per-minute free limit. The `heartbeat-coordinator` job also ran a full turn on the same session every 30 minutes. Resetting the main session from the dashboard (Home → `/reset`, which keeps the history stored but out of the prompt) took it to 0 tokens, and the heartbeat was turned off (`agents.defaults.heartbeat.every: "0m"`). After that, WhatsApp messages went through normally.
---

## 10. Week 9: Multi-Agent Orchestration

### Goal

Handbook Week 9: one entry point that routes every message to the right agent, or splits it across several, and returns one unified reply. The handbook's example: *"Find me affordable homes in Pasadena and tell me whether prices are rising"* → property search and market stats in parallel, merged. (The handbook's email agent comes in Week 11; today the registry has five agents.)

### Pipeline

```text
"Find me affordable homes in Pasadena and tell me whether prices are rising."
   │  splitClauses()   at sentence breaks, and at "and / also / plus / then" + a new request word
   ▼
["Find me affordable homes in Pasadena", "tell me whether prices are rising."]
   │  classify()       each clause, with the agents' own detectors (same priority as the old router)
   ▼
[property_search, market_stats]
   │  cityIn(message) = "Pasadena" → passed to the market part (its clause names no city)
   │  Promise.allSettled([propertySearchAgent(…), marketStatsAgent(…, { city: "Pasadena" })])
   ▼
combineResults()  →  { intent: "mixed", status, response: "🏠 Listings … ━━━ … 📈 Market …", data: { parts } }
```

### Design decisions

- **Classification by clause, using the existing detectors.** Each agent already knew how to recognize its questions (`isKnowledgeQuestion`, `isMarketQuestion`, `isRecommendationQuery`, `isSemanticQuery`). The orchestrator reuses them, in the old router's priority order, on each clause. Property search used to be the router's fallback; per clause it needs a positive signal (`SEARCH`: an action plus a kind of home, or criteria like "3 bed" or "under $1M"), or every leftover phrase would start a search.
- **Careful splitting.** "and" only splits when a new request follows ("and tell…", "and what's…"), so "homes with a pool and a view" stays one request. A clause with no signal ("What about condos?", "Thanks!") joins the request before it, which keeps "Is now a good time to buy in San Diego? What about condos?" a single market question about condos.
- **Single requests are unchanged.** If the plan has one agent, the whole message goes to it and its result comes back as is. Every earlier routing test passes untouched.
- **Shared context, not shared state.** The city named in the message is passed as a hint to parts that don't name their own; a part that names one keeps it ("…homes in San Diego and tell me if prices are rising in Irvine"). The agents run in parallel, so passing the city directly is more reliable than one agent reading what another wrote to the session.
- **Failure isolation.** `Promise.allSettled` instead of `Promise.all`: if one agent throws, the others' answers still come back, and only that section says it couldn't be answered.
- **One overall status.** Any answered part makes the reply `success`; otherwise a follow-up question makes it `needs_input`; `error` only if every part failed. The plugin gives mixed replies their own guidance: relay every section, ask any follow-up a section contains, and say which part is unavailable.
- **Capped at 3 agents** per message, to keep replies readable and model calls bounded.
- **Testable without a database.** `orchestrate()` takes the agent registry as an optional parameter, so the unit tests run it with fake agents (timing, city sharing, failures).

### In OpenClaw

The `idx_assistant` tool sends the user's whole message (and optional `newSearch`) to `orchestrate()`. The five specialist tools remain: for a single request, the model can still pass structured fields (budget, bedrooms, ZIP, result number) that the regex parsers would miss. The skill tells the model to use `idx_assistant` for mixed requests or when unsure.

### Proof (WhatsApp)

The handbook's mixed request in one message: a Pasadena market snapshot ($1.29M median, seller's market) and the search's budget question in one reply. The follow-ups "Under $1.3M" and "3 bedrooms" then continued the search and returned Pasadena listings under budget.

<img src="docs/images/week9-whatsapp-orchestrator.png" alt="WhatsApp: the handbook's mixed request answered with a market snapshot and a budget question, then follow-ups return listings" width="640">

### Testing

- `npm test` (`test/unit/orchestrator.test.ts`, 23 tests):
  - splitting: sentence breaks and "and/also" before a new request, not inside one
  - the handbook example and four other mixed requests plan the right agents
  - nine single requests route exactly as the old router did
  - clauses with no signal join the request around them; at most 3 agents
  - with fake agents: two 100 ms agents finish in under 190 ms (parallel); the market part gets the shared city, a part with its own city keeps it; a failing agent leaves the others' answers intact; a single request returns the agent's result unchanged; combined status and formatting
- `npm run test:db` (`test/integration/orchestrator.test.ts`), against MySQL:
  - the handbook example: property search asks for a budget, market stats answers for Pasadena
  - a fully specified search plus a market question: both parts succeed
  - single requests still go to one agent
  - a follow-up after a mixed message continues the search conversation

---

## 11. Week 10: WhatsApp Integration Layer

### Goal

Handbook Week 10: connect the multi-agent system to WhatsApp with an `onWhatsAppMessage()` handler, WhatsApp-friendly formatting, and graceful errors. WhatsApp itself was already connected through OpenClaw ([Section 13](#13-openclaw-integration)), so this week is the layer between the channel and the orchestrator.

### What OpenClaw already provides, and what this layer adds

| Concern | Who handles it |
|---|---|
| WhatsApp connection, linked device, reconnects | OpenClaw channel |
| Typing indicator while a turn runs | OpenClaw (`agents.defaults.typingMode`; instant in direct chats) |
| Splitting long messages | OpenClaw (`channels.whatsapp.textChunkLimit`, 4,000; `streaming.chunkMode` `length` or `newline`) |
| Markdown → WhatsApp markup for the model's reply | OpenClaw |
| Help menu, "start over" | `src/whatsapp/handler.ts` |
| Tables, headings, links → WhatsApp-safe text; a 3,500-character cap | `src/whatsapp/format.ts` |
| Listing cards | `listingCard()` in `format.ts`, used by property search |
| A friendly reply instead of an exception | `handler.ts` |

### Pipeline

```text
WhatsApp ──► OpenClaw channel ──► model ──► idx_assistant(message)
                                              │ handleWhatsAppMessage()
                                              │   "hi" / "help" / "what can you do?"  → HELP_TEXT
                                              │   "start over" / "new search" / "reset" → clearSession(), ask for a city
                                              │   anything else → orchestrate() (Week 9)
                                              │   formatForWhatsApp() → fitForWhatsApp(3,500)
                                              │   exception → "Sorry, I hit an issue. Please try again."
                                              ▼
                           toToolResult(): status + guidance + forOpenClawMarkdown(reply)
                                              ▼
                           model copies the reply ──► OpenClaw Markdown → WhatsApp ──► user
```

`onWhatsAppMessage(message, userId)` keeps the handbook's signature (text in, text out); the plugin uses `handleWhatsAppMessage()`, which returns the full `AgentResult` so the status and guidance still reach the model.

### Listing cards

```text
🏠 1. *44 Fallbrook, Irvine*
💰 $735,000 | 🛏 3bd/2ba | 📐 1,084 sqft | Condo
📅 61 days on market · 📸 25 photos
```

The photo count comes from `L_PictureCount` (`PhotoCount` in `ListingRow`); "1 day" is singular.

### Design decisions

- **Formatting in code, not left to the model.** The agents' replies (and the knowledge agent's passages, which include Markdown tables) are converted to WhatsApp-safe text before they leave the tool, so the result is the same whichever model is configured. Tables become `• *first cell*: rest · …` lines, since WhatsApp can't show tables.
- **Cutting at a boundary.** Replies over 3,500 characters (below OpenClaw's 4,000 chunk limit, leaving room for a model's sentence) are cut at the last paragraph break, or failing that a line break, never mid-card or mid-bullet, with a note offering more detail.
- **Two bold syntaxes.** WhatsApp bold is `*text*`, but OpenClaw reads the model's reply as Markdown, where `*text*` is italic. Text the handler returns uses WhatsApp syntax; `forOpenClawMarkdown()` converts it to `**text**` in the tool result, and OpenClaw converts that back to WhatsApp bold. Underscore italics and inline code are left alone.
- **The model must relay, not summarize.** The tool result is read by OpenClaw's model, which writes the actual message. The first guidance ("send it as is; you may add one short sentence") led `gemini-3.5-flash-lite` to send only the sentence, as if the cards had already been shown. The guidance now states that the user has not seen the text and that the reply must contain all of it, copied exactly, with at most one added sentence. The same wording applies to mixed (orchestrated) replies.
- **Greetings go to the tool.** The coordinator's workspace files (`~/.openclaw/workspace/coordinator/IDENTITY.md`, `AGENTS.md`), which OpenClaw injects into every prompt, described a generic "Chief of Staff" persona, and the model answered "Hi" from it. They now describe the IDX Exchange home assistant and tell the model to call `idx_assistant` for greetings, help and "start over". The help regex itself was already case-insensitive.
- **`help` is a result intent, not a task.** `AgentIntent` gains `"help"`; the orchestrator's `TaskIntent` excludes it, since only the handler produces it.

### Proof (WhatsApp)

"Hi" returns the help menu with bold labels. "3-bedroom homes in Irvine under 1.5M" returns the applied filters and five listing cards, relayed in full by the model.

<img src="docs/images/week10-whatsapp-cards.png" alt="WhatsApp: the help menu, then five Irvine listing cards" width="640">

### Testing

- `npm test` (`test/unit/whatsapp.test.ts`, 12 tests): tables, headings, bold and links converted; WhatsApp issues detected; OpenClaw bold conversion; long replies cut at a paragraph or line break; cards (including "1 day"); the handler's help menu in any capitalization, start over, a thrown error, and an empty reply, using a fake orchestrator.
- `npm run test:whatsapp` (`test/integration/whatsapp.test.ts`, 7 tests), against MySQL and the embedding provider: a scripted conversation (help menu, a three-step search, "more like #2", an Irvine market question, a knowledge question with a table, the mixed Pasadena request, start over). Every reply is checked for WhatsApp formatting and length, and the transcript is printed.

---

## 12. Week 11: Email Agents & Safety Guardrails

### Goal

Handbook Week 11: automated email workflows for listing alerts, market reports and property summaries, with strict human-approval guardrails so no email is ever sent without explicit confirmation. Deliverables: an email agent with a draft-then-approve workflow, a weekly market report template populated from `california_sold`, and a passing safety guardrail test suite.

### The four emails

| Email | Ask | Data | Template |
|---|---|---|---|
| Weekly market report | *"Email me the weekly market report for Irvine"* | `california_sold`: this week (the last 7 days of the data) vs. the week before, the 12-month report from Week 5 (`getMarketReport`), monthly medians, up to 10 recent closings; inventory from `rets_property` | `marketReportEmail()` |
| New-listing alert | *"Save this search and email me new listings"* | The conversation's search filters → `saved_searches`; active listings via `activeListingWhere()` (≤ 50 rows), newest on market first, minus listings already sent to that address | `listingAlertEmail()` |
| Property summary | *"Email me a summary of #2"* | One `rets_property` row (photos from `L_Photos`, remarks, HOA, lot, agent), `validateWithComps()` and up to 5 similar-size recent sales | `propertySummaryEmail()` |
| Recommendation digest | *"Email me homes similar to #2"* | The Week 7 `recommendationAgent()` result, plus one photo per listing | `recommendationDigestEmail()` |

Every template returns `{ subject, html, text }`: inline-styled HTML (Gmail strips `<style>` blocks) and a plain-text version, which is also the WhatsApp preview.

### Draft, then approve

```text
"Email me the weekly market report for Irvine at jane@example.com"
   │  model → idx_email_draft            (or idx_assistant → orchestrator → emailAgent)
   ▼
emailAgent(): recipient (message / hint / the one used earlier; asks if none) → which email → compose → draftEmail()
   │  email_drafts row: status pending_approval, content_hash, expires in 60 min
   ▼
status "pending_approval": "📧 Email draft (not sent yet) · To · Subject · preview · Reply send or cancel"
   │
"send it"
   │  model → idx_email_send { draftId }
   │  (or "Send" reaching idx_assistant / idx_email_draft while a draft waits: the same gate applies)
   ▼
OpenClaw before_tool_call → emailApprovalGate()
   │  checkSendable(draft) fails → block (nothing asked, nothing sent)
   │  otherwise: requestApproval() → random token; only sha256(token + content hash) goes on the draft row
   │  returns params override { draftId, approvalToken } + requireApproval: "Send email to …" / subject / allow-once | deny, 5 min
   ▼
WhatsApp approval prompt → user reacts 👍 (or /approve <id> allow-once)
   │  OpenClaw applies the hook's params override ONLY on approval → the tool receives approvalToken
   │  (👎 / timeout: call blocked, token never delivered; onResolution clears the stored hash)
   ▼
idx_email_send.execute → sendApprovedEmail(draftId, userId, approvalToken)
   1. verifyApproval()                     token matches the stored hash for this content, ≤ 6 min old
   2. checkSendable()                      same conversation, pending, not expired, unchanged, valid recipient, safe HTML
   3. checkRateLimit()                     ≤ 20 sends per conversation per 24 h
   4. claim()                              pending_approval → sending + token cleared, in one conditional UPDATE
   5. transport.send()                     Gmail (App Password) or outbox/<time>-<id>.eml
   6. finish(sent | failed)                + saved search remembers the listings it sent
   ▼
"✅ Sent "Weekly market report: Irvine …" to jane@example.com via Gmail."
```

👎, a timeout, or no approval route all block the call in OpenClaw before our code runs. If the gate were somehow skipped, `sendApprovedEmail()` would have no valid token, and it refuses.

### Safety rules, and where each is enforced

| Handbook rule | Enforcement | Test (`test/unit/emailSafety.test.ts`) |
|---|---|---|
| Never send without explicit approval; queue as a draft, show a preview, require confirmation | The agent and `idx_email_draft` only create drafts. Sending exists only in `idx_email_send`, which OpenClaw gates with `requireApproval` (`allow-once`/`deny`, no "allow always"). The proof of approval is a random token the gate creates and OpenClaw passes to the tool only after the user approves. The model never sees it, and only its hash is stored. It's single-use, expires after 6 minutes, and is bound to the draft and its content hash | drafting never sends; no token or a made-up one, deny, timeout, cancel or an unknown decision → nothing sent; a newer request voids the older token; a token for one draft can't send another; content or recipient changed after approval → refused; tokens expire, are stored only as a hash and can't be reused; the gate asks for exactly one draft and only offers allow-once/deny; a token the model puts in the call is replaced; 👎 → refused |
| Every outbound action requires approval, and nothing runs autonomously | One send per draft: `claim()` is atomic, so a resend or two simultaneous sends can't both go out. Only the conversation that drafted it can send it, within 60 minutes. At most 20 sends a day. OpenClaw is built to reject approvals on unattended runs (cron, heartbeat; see `trigger` in its hook context), so a scheduled job can draft but not send | sent once, then refused; two simultaneous sends → one; another conversation → refused; expired → refused; discarded → refused; daily limit; a failed send is marked failed and not silently retried |
| Never expose API keys or credentials in logs | The password is read only by `emailPassword()` for the transport; it isn't part of `config`. SMTP errors pass through `redactSecrets()` before they're stored or shown. Logs mask addresses (`ja•••@gmail.com`) | secrets redacted from errors; a Gmail error that echoes the password reaches the user redacted; `config.email` has no password |
| Return result sets of ≤ 50 rows per query | Every email query has `LIMIT 50` or less; emails show at most 10 listings | listing alert capped at 10 |
| (Email-specific) | One plain recipient address, no line breaks, commas or display names (header injection). Subjects are cleaned to one line. All database text is HTML-escaped; only http(s) links and images; no `<script>`, event handlers or `javascript:` URLs; size cap | recipient validation; injected `Bcc:` refused; unsafe HTML refused; templates escape listing text and drop `javascript:` photos |

### Design decisions

- **OpenClaw's approval prompt, not a chat keyword.** If "send it" alone sent the email, the model would decide when something leaves the system, and a model can misread, or be told by text inside a listing to call a tool. Instead the send tool is gated by OpenClaw's plugin approval flow: the user sees the recipient and subject and decides with 👍/👎 (or `/approve`).
- **How the tool knows the user approved: a token passed through OpenClaw.** The gate returns a parameter override carrying a fresh random token, and OpenClaw applies a hook's overrides only after approval. So the token reaching the tool is proof of 👍. Only the token's hash is stored, on the draft row in MySQL. The first version kept the approval in memory, written by OpenClaw's `onResolution` callback. In the live WhatsApp test, OpenClaw recorded the 👍 ("Plugin approval allowed once") but the send tool found no approval and refused. The hook and the tool evidently didn't share module state (OpenClaw runs plugins from captured copies). The send failed closed, as designed, and the token carried in the call's parameters doesn't depend on shared memory.
- **Two independent locks.** OpenClaw blocks the call without an approval, and our code refuses without a valid token for that exact content. Either one alone stops an unapproved email, and the second one doesn't depend on OpenClaw's configuration.
- **Drafts in MySQL.** `email_drafts` keeps every draft's recipient, content, hash and outcome (sent, failed, discarded, expired), so there's an audit trail and drafts survive a Gateway restart. Timestamps are passed from Node, never `NOW()`, because the MySQL container runs in UTC while mysql2 writes local time.
- **Alerts remember what they sent.** `saved_searches` is keyed by recipient and a readable label (*"Irvine · up to $1,500,000 · 3+ beds"*). After an alert is sent, its listing ids are added to `sent_listing_ids`, so the next alert only has new listings. The data is a static snapshot, so "new" means "not sent to you before", newest on market first.
- **Gmail or the outbox.** nodemailer's Gmail transport needs an App Password, which is free but needs 2-Step Verification. Without one, the same message is written to `outbox/*.eml`, so the whole workflow works and can be demonstrated without real sends.
- **The handbook's names.** `draftEmail()` and `sendApprovedEmail()` keep the handbook's two steps. `sendApprovedEmail()` takes a draft id instead of a draft object, so the content sent is always the stored, approved content and never something the caller passes in.

### Proof (WhatsApp + Gmail)

*"Email me the weekly market report for Irvine at …"* produced the draft preview. A single capitalized *"Send"* triggered OpenClaw's plugin approval for `idx_email_send`. The screenshot is from after the fixes below, so the prompt shows only the recipient and subject, with Allow Once / Deny. After 👍, `idx_email_send` received the approval token and the email went out through Gmail. It arrived with every section filled from `california_sold`: this week vs. last, the period's stats, the monthly median table and the 10 most recent closings.

<img src="docs/images/week11-whatsapp-email-draft.png" alt="WhatsApp: the weekly market report draft preview, marked not sent yet" width="640">

<img src="docs/images/week11-whatsapp-email-approval.png" alt="WhatsApp: OpenClaw's plugin approval prompt for idx_email_send, a 👍 reaction, and the sent confirmation" width="640">

Fixes made during live testing, before the final run shown:
- The first "Send" (capitalized, as a phone types it) went to `idx_assistant` instead of `idx_email_send`. The email agent's reply had the generic draft guidance ("don't call `idx_email_send` now"), so the model asked again. Lowercase "send" happened to get `idx_email_send`. Guidance alone wasn't enough: it still left the send depending on the model making a second tool call. So the approval gate now also pauses `idx_assistant` and `idx_email_draft` when their message is a "send it" (`SEND_DRAFT`, case-insensitive) and a draft is waiting. It adds `sendDraftId` plus the approval token, and that tool sends on 👍. Whichever of these tools the model picks, "Send" brings up the approval prompt. The `send_requested` guidance remains as a fallback.
- In the next run, "Send" got no tool call at all: Flash Lite replied "Let me know if you'd like me to send this draft", while a typo, "Sebd", got `idx_email_send`. Gating can't catch a message no tool receives. So a `before_prompt_build` hook, `emailTurnHint()`, now reads the user's current message (`currentUserMessage`, never reconstructed history). When it's a bare send or cancel and a draft is waiting in that conversation, the hook appends one line telling the model which tool to call for which draft. It also narrows the turn's tools (`toolsAllow`) to `idx_email_send` and `idx_email_discard`. The hook can't approve or send anything; the 👍 gate still decides. OpenClaw requires `plugins.entries.idx-exchange.hooks.allowConversationAccess: true` for a non-bundled plugin to use this hook.
- The report's period heading now says "Last ~6 months … the data starts …" when the data is shorter than the 12-month window.

### Testing

- `npm test`:
  - `test/unit/emailSafety.test.ts` (28 tests): the guardrail suite in the table above, plus the agent drafting without sending and asking for an address instead of guessing one, and the outbox writing a real `.eml`.
  - `test/unit/emailTemplates.test.ts` (8 tests): the four templates (subjects, week-over-week numbers, comp verdicts, 10-listing cap), HTML escaping and safe photo URLs, `L_Photos` parsing, request recognition, and orchestrator routing (*"Find 3-bedroom homes in Irvine and email me the weekly market report"* → property search + email).
- `npm run test:email` (`test/integration/email.test.ts`), against MySQL:
  - the weekly market report template is filled from `california_sold`, and a property summary is built for a real Irvine listing
  - a WhatsApp conversation: search, then draft a summary, a listing alert and a market report, which reuses the address; nothing is sent
  - "send it" → refused without approval → approved → delivered once to a temporary outbox → a resend is refused
  - the next alert skips listings already sent
  - "cancel" discards a draft
  - a similar-homes digest
  - HTML previews of each template are written to `outbox/previews/`

---

## 13. OpenClaw Integration

### How a WhatsApp message reaches the agents

```text
WhatsApp ──► OpenClaw Gateway (channel + session) ──► OpenClaw agent (LLM)
                                                         │ reads skill idx-real-estate
                                                         │ picks a tool, fills its parameters
                                                         ▼
                              openclaw-plugin/index.ts  tool.execute(params)
                                                         │ sessionKey → per-conversation session
                                                         ▼
                              orchestrate() (idx_assistant) or one agent directly:
                              propertySearchAgent / marketStatsAgent / semanticSearchAgent / recommendationAgent / knowledgeAgent
                                                         │ MySQL (+ Ollama/Gemini embeddings)
                                                         ▼
                              "status: … / guidance / --- / reply"  ──► LLM writes the answer ──► WhatsApp
```

Before this plugin existed, OpenClaw answered real estate questions from its own model's general knowledge: plausible, but not MLS data (no real listings, guessed prices). The plugin makes the agents callable tools, and the bundled skill tells the model to use them instead of answering from memory.

### The plugin

`openclaw-plugin/` is an OpenClaw **tool plugin**, installed with `openclaw plugins install --link ./openclaw-plugin`:

- **No SDK import, no build step.** The entry is a plain object with `register(api)`; OpenClaw accepts that shape, so the plugin needs no runtime import from the OpenClaw SDK. For linked local installs OpenClaw loads the TypeScript directly with its own transformer (`jiti`), so the plugin imports the agents straight from `src/`.
- **Manifest** (`openclaw.plugin.json`): the tool names in `contracts.tools` (OpenClaw requires them, to know what a plugin owns without loading it), `activation.onStartup`, and `skills: ["./skills"]`.
- **`.env` loading.** OpenClaw doesn't run the plugin from the repo: it runs a copy from `~/.openclaw/tmp/plugin-captures/…`, so a `.env` can't be found relative to the running file. At registration the plugin calls `loadProjectEnv(api)`, which loads the repo's `.env` using the plugin's real install path (`api.source` / `api.rootDir`), or an explicit `envFile` plugin setting. It logs which file it used (never the password).
- **The project `.env` wins over inherited variables.** `src/config.ts` parses `.env` into its own map, and values there take priority over `process.env`. In the first live test, the Gateway process had inherited a different `MYSQL_PASSWORD`, which produced `Access denied for user 'root'` even though MySQL was up. `process.env` itself is never modified, so OpenClaw is unaffected. Settings are read on access, and the MySQL pool is created on first query, so a `.env` loaded during registration applies everywhere.

### Tools

| Tool | Agent | Required | Optional structured fields |
|---|---|---|---|
| `idx_property_search` | `propertySearchAgent` | `query` | `newSearch`, `city`, `maxPrice`, `minBeds`, `minBaths`, `minSqft`, `propertyTypes` (one or more), `pool`, `view` |
| `idx_market_stats` | `marketStatsAgent` | `question` | `city`, `zip`, `propertyType`, `months` |
| `idx_semantic_search` | `semanticSearchAgent` | `description` | `city`, `maxPrice`, `minBeds`, `minBaths`, `minSqft`, `propertyTypes` (one or more) |
| `idx_recommend` | `recommendationAgent` | `request` | `resultNumber` (position in the last list shown), `address`, `listingId` |
| `idx_knowledge` | `knowledgeAgent` | `question` | — |
| `idx_assistant` | `orchestrate()` (Week 9) | `message` | `newSearch` |
| `idx_email_draft` | `emailAgent()` (Week 11) | `request` | `to`, `kind`, `city`, `zip`, `resultNumber`, `address`, `listingId` |
| `idx_email_send` | `sendApprovedEmail()` (Week 11), behind the approval gate | `draftId` | — |
| `idx_email_discard` | `discardDraft()` (Week 11) | — | `draftId` |

- **The model's understanding beats the regexes.** The model always passes the user's own words, and fills in the structured fields it understood. Agents take these as `hints`: non-null hints override what the regex parsers extracted. A request like "pasadena houses, 4 bedrooms, max 1.6m" therefore works even though the Week 2 parser only finds cities after the word "in". With no hints, behavior is unchanged; all 20 baseline replies were re-verified as identical.
- **Several property types.** "Condos and townhomes" is passed as `propertyTypes: ["Condominium", "Townhouse"]` and becomes `L_Type_ IN (…)` in `activeListingWhere()`. The Week 2 parser also detects several types in plain text. A later single choice ("just townhomes") replaces the earlier set. Property cards now show each listing's type (House / Condo / Townhome), so results can be checked at a glance.
- **No invented criteria.** The parameter descriptions and the skill tell the model to fill in only what the user stated. In an early test the model supplied a $1.5M budget the user never gave, just to get past the Week 4 budget question.
- **Sessions per conversation.** Each tool gets OpenClaw's trusted tool context. `sessionIdFor()` keys the agents' session on OpenClaw's `sessionId`, falling back to `sessionKey` and then the sender id. `sessionId` is regenerated on `/new`, so a fresh chat forgets earlier filters; `sessionKey` stays the same for a WhatsApp chat across `/new`, and keying on it once carried an old $1.5M budget into a new conversation. Two chats never share search state, and `newSearch: true` clears it mid-conversation. Successful searches also state the filters they applied (e.g. "Irvine · Condo or Townhome · up to $1,500,000 · 3+ beds"), so an unexpected constraint is visible in the reply.
- **What the model sees.** Each result is `status: <status>`, then one line of guidance for that status, then the agent's reply. The guidance tells the model to answer only from the result, to ask the follow-up on `needs_input`, and not to fall back to general knowledge on `error` (e.g. MySQL offline). `idx_knowledge` results get their own guidance: answer only from the passages, briefly, with a "Source:" line, and say so if they don't cover the question. The structured `data` goes in the result's `details`, not the model's text.
- **Errors.** Every tool call is wrapped: an exception becomes a `status: error` result instead of a failed tool call.
- **WhatsApp sessions (OpenClaw config).** With OpenClaw's default `session.dmScope: "main"`, every WhatsApp DM shares the agent's main session, along with CLI runs that don't pass `--session-key`. In testing, that session had built up an earlier "Irvine condos under $1.5M" conversation. It couldn't be archived, and neither `/new` from WhatsApp nor `/reset` from the CLI reset it, so the model kept passing `maxPrice: 1500000` on new questions. OpenClaw's audit log (`audit_events` in `~/.openclaw/state/openclaw.sqlite`) showed every WhatsApp tool call running under the same session id. Setting `session.dmScope: "per-channel-peer"` gives each WhatsApp chat its own session and fixed it. (A tool definition that used $1.5M as its example price was also removed, since small models copy examples.)
- **Commands need the allowlist (OpenClaw config).** In a WhatsApp self-chat (messaging your own number), plain messages reach the agent even when your number isn't in `channels.whatsapp.allowFrom`, but chat commands don't: OpenClaw only accepts commands from authorized senders. In testing, `/new` was silently passed to the model as ordinary text, so the conversation never reset. Adding the user's own number to `channels.whatsapp.allowFrom` fixed it.
- **Reply prefix (OpenClaw config).** Once your number is in `allowFrom`, OpenClaw turns on its self-chat safeguards, which prefix every reply with the agent's identity name (here `[Chief of Staff]`) when no `channels.whatsapp.responsePrefix` is set. Setting it to `""` removes the prefix.
- **Reloading after adding a tool.** A new tool changes the plugin's declared capabilities, so `openclaw plugins reload idx-exchange` is refused until it's re-run with `--accept-capabilities`.
- **Always visible (`catalogMode: "direct-only"`).** With OpenClaw's Code Mode on (as in this setup), plugin tools normally sit in a searchable catalog, and the model only sees a few generic tools (`exec`, `openclaw`, …). In the first live test, `gemini-3.5-flash-lite` never searched that catalog and answered "is now a good time to buy in San Diego?" from general knowledge: the run showed `codeModeEngaged: true` and no tool calls. Marking the tools direct-only keeps them in the model's tool list on every turn.

### The skill

`skills/idx-real-estate/SKILL.md` covers:
- **Scope:** use the tools for any California listing or market question; never answer those from general knowledge or web search.
- **Which tool:** property search for criteria, semantic search for style and features, market stats for market conditions, recommendations for "more like this one", the knowledge base for definitions and field/table questions, and `idx_assistant` (the orchestrator) for mixed requests or when unsure.
- **Calling:** pass the user's words plus the structured fields, follow up on `needs_input`, use `newSearch` when the user starts over, and give `idx_recommend` a `resultNumber` or `address`.
- **Answering:** keep the numbers exactly as returned, add nothing, and note that market numbers describe the dataset's date range. Knowledge answers come only from the returned passages and end with a source.

### Testing

- `npm test` (`test/unit/plugin.test.ts`) checks that:
  - the manifest, package entry and registered tools agree
  - every tool schema is well-formed
  - sessions are isolated per conversation
  - results carry status and guidance
  - the skill's frontmatter is valid and mentions every tool
- Before release, the plugin was also driven the way OpenClaw would call it, against SQLite and a mock Gemini:
  - a three-turn search where the model's structured fields supply the budget and bedrooms
  - two chats with independent sessions
  - `newSearch`
  - ZIP and city/type/month hints for market stats
  - city and price hints for semantic search
  - a simulated MySQL outage, which returns `status: error`
- The real proof is on your machine: `openclaw agent --agent coordinator --json --message "Is now a good time to buy in San Diego?"` should list `idx_market_stats` in `result.meta.agentMeta.terminalReceipt.successfulToolNames`, and the answer should quote numbers from your data.

---

## 14. Runtime and Tooling

- TypeScript runs directly on Node (24.22.1+, which the OpenClaw submodule requires) using built-in type stripping; there is no build step.
- Because of that, type-only imports must use `import type` / `import { type X }`, and relative imports include the `.ts` extension.
- `ts-node` is not used; it is incompatible with TypeScript 7.
- `npm run typecheck` runs `tsc --noEmit` over `src/` and `test/` (`allowImportingTsExtensions` is enabled in `tsconfig.json`; `openclaw/` is excluded).
- Tests use Node's built-in runner (`node:test` + `node:assert/strict`), so there are no test dependencies.
- Configuration is read only in `src/config.ts`; no other module touches `process.env`.

---

## 15. Data Notes

Profiling the local `california_sold` import (October 2026):

- **98,552 rows**, all `PropertyType = 'Residential'`
- Close dates run **Mar 18 – Sep 17, 2026**, about 16–17k sales per full month. March and September are partial.
- **4 rows have typo close dates** (2028, 2030 ×2, 2072); they are ignored because they are after today
- Every `CloseDate` is well-formed `YYYY-MM-DD`
- The handbook describes 2021–2025 coverage. With ~6 months of data, market reports show a 6-month trend and no year-over-year comparison. Importing a longer dataset turns YoY on automatically, with no code changes.
- `rets_property` has **55,212 rows, all active and residential**; 54,891 have remarks, averaging about 1,300 characters. Biggest cities: Los Angeles (4,015), San Diego (2,198), San Jose (1,047), Irvine (723). MySQL version is 8.4.
