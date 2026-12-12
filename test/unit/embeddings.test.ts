import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { config, envFilePath, loadEnvFile } from "../../src/config.ts";
import {
  embedBatch,
  embedModel,
  embedProvider,
  embedQuery,
  formatInput,
  maxBatch,
  usesTaskPrefixes,
} from "../../src/embeddings/client.ts";
import { OllamaUnavailableError } from "../../src/embeddings/ollama.ts";

// Each test controls the settings through its own .env; the real one is restored at the end.
const original = envFilePath();
after(() => {
  if (original) loadEnvFile(original);
});
function useEnv(contents: string) {
  const path = join(mkdtempSync(join(tmpdir(), "idx-embed-")), ".env");
  writeFileSync(path, contents);
  loadEnvFile(path);
}

test("provider defaults to Gemini; EMBED_PROVIDER=ollama switches model and settings", () => {
  useEnv("");
  assert.equal(embedProvider(), "gemini");
  assert.equal(embedModel(), "gemini-embedding-2");
  assert.equal(maxBatch(), 100);
  useEnv("EMBED_PROVIDER=ollama\nOLLAMA_URL=http://localhost:9999/\n");
  assert.equal(embedProvider(), "ollama");
  assert.equal(embedModel(), "embeddinggemma-2:270m");
  assert.equal(config.embeddings.ollamaUrl, "http://localhost:9999", "trailing slash removed");
  assert.equal(maxBatch(), 64);
  useEnv("EMBED_PROVIDER=ollama\nOLLAMA_EMBED_MODEL=embeddinggemma-2:270m-q8_0-text\n");
  assert.equal(embedModel(), "embeddinggemma-2:270m-q8_0-text");
  useEnv("EMBED_PROVIDER=openai\n");
  assert.throws(() => embedProvider(), /must be "gemini" or "ollama"/);
});

test("the model is read per call, so a .env loaded later (as in OpenClaw) takes effect", () => {
  useEnv("");
  assert.equal(embedModel(), "gemini-embedding-2");
  useEnv("EMBED_PROVIDER=ollama\n");
  assert.equal(embedModel(), "embeddinggemma-2:270m");
});

test("EmbeddingGemma and gemini-embedding-2 get task prefixes; gemini-embedding-001 doesn't", () => {
  assert.ok(usesTaskPrefixes("embeddinggemma-2:270m"));
  assert.ok(usesTaskPrefixes("gemini-embedding-2"));
  assert.ok(!usesTaskPrefixes("gemini-embedding-001"));
  const m = "embeddinggemma-2:270m";
  assert.equal(formatInput("craftsman", "query", undefined, m), "task: search result | query: craftsman");
  assert.equal(formatInput("What is DOM?", "question", undefined, m), "task: question answering | query: What is DOM?");
  assert.equal(formatInput("Nice home", "document", "Irvine condo", m), "title: Irvine condo | text: Nice home");
  assert.equal(formatInput("Nice home", "document", undefined, m), "title: none | text: Nice home");
  assert.equal(formatInput("x", "query", undefined, "gemini-embedding-001"), "x");
});

// ---------------------------------------------------------------------------
// A fake Ollama server: records requests, returns 1024-dim vectors.
// ---------------------------------------------------------------------------
async function fakeOllama(handler: (body: any) => { status?: number; json: unknown }) {
  const requests: any[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      requests.push({ url: req.url, body });
      const { status = 200, json } = handler(body);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("Ollama: one /api/embed call per batch, prefixed inputs, normalized 768-dim vectors", async () => {
  const ollama = await fakeOllama((body) => ({
    json: { embeddings: body.input.map((_: string, i: number) => Array.from({ length: 1024 }, (_, k) => (k === i ? 3 : 0) + 1)), prompt_eval_count: 42 },
  }));
  try {
    useEnv(`EMBED_PROVIDER=ollama\nOLLAMA_URL=${ollama.url}\n`);
    const { vectors, tokens } = await embedBatch(
      [{ text: "Charming craftsman", title: "Pasadena home" }, { text: "Modern condo" }],
      "document",
    );
    assert.equal(ollama.requests.length, 1);
    assert.equal(ollama.requests[0].url, "/api/embed");
    assert.deepEqual(ollama.requests[0].body, {
      model: "embeddinggemma-2:270m",
      input: ["title: Pasadena home | text: Charming craftsman", "title: none | text: Modern condo"],
      truncate: true,
    });
    assert.equal(tokens, 42);
    assert.equal(vectors.length, 2);
    for (const v of vectors) {
      assert.equal(v.length, 768, "truncated to EMBED_DIMS");
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
      assert.ok(Math.abs(norm - 1) < 1e-5, "re-normalized");
    }
    const q = await embedQuery("What does DOM mean?", "question");
    assert.equal(ollama.requests[1].body.input[0], "task: question answering | query: What does DOM mean?");
    assert.equal(q.length, 768);
  } finally {
    await ollama.close();
  }
});

test("Ollama not running → OllamaUnavailableError with how to start it", async () => {
  const ollama = await fakeOllama(() => ({ json: {} }));
  await ollama.close(); // nothing listens there now
  useEnv(`EMBED_PROVIDER=ollama\nOLLAMA_URL=${ollama.url}\n`);
  await assert.rejects(embedQuery("craftsman"), (e: unknown) => e instanceof OllamaUnavailableError && /ollama serve/.test(String(e)));
});

test("model not downloaded → tells you the ollama pull command", async () => {
  const ollama = await fakeOllama(() => ({ status: 404, json: { error: 'model "embeddinggemma-2:270m" not found, try pulling it first' } }));
  try {
    useEnv(`EMBED_PROVIDER=ollama\nOLLAMA_URL=${ollama.url}\n`);
    await assert.rejects(embedQuery("craftsman"), /ollama pull embeddinggemma-2:270m/);
  } finally {
    await ollama.close();
  }
});

test("a wrong number of vectors back is an error, not a silent mismatch", async () => {
  const ollama = await fakeOllama(() => ({ json: { embeddings: [Array(768).fill(1)] } }));
  try {
    useEnv(`EMBED_PROVIDER=ollama\nOLLAMA_URL=${ollama.url}\n`);
    await assert.rejects(embedBatch([{ text: "a" }, { text: "b" }], "document"), /returned 1 embeddings for 2 inputs/);
  } finally {
    await ollama.close();
  }
});

test("Gemini path still sends batchEmbedContents with prefixes and output dims", async () => {
  useEnv("GEMINI_API_KEY=test-key\n");
  const realFetch = globalThis.fetch;
  let sent: any;
  globalThis.fetch = (async (url: string, init: any) => {
    sent = { url, body: JSON.parse(init.body), key: init.headers["x-goog-api-key"] };
    return new Response(JSON.stringify({ embeddings: [{ values: Array(768).fill(2) }] }), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const v = await embedQuery("craftsman");
    assert.match(sent.url, /models\/gemini-embedding-2:batchEmbedContents$/);
    assert.equal(sent.key, "test-key");
    assert.equal(sent.body.requests[0].content.parts[0].text, "task: search result | query: craftsman");
    assert.equal(sent.body.requests[0].embedContentConfig.outputDimensionality, 768);
    assert.equal(v.length, 768);
  } finally {
    globalThis.fetch = realFetch;
  }
});
