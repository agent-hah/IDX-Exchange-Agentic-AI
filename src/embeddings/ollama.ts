/**
 * Local embeddings through Ollama (https://ollama.com), e.g. EmbeddingGemma 2.
 *
 *   ollama pull embeddinggemma-2:270m
 *   EMBED_PROVIDER=ollama   (in .env)
 *
 * No API key and no quota; Ollama must be running (the Ollama app, or
 * `ollama serve`) whenever the agents embed a query, not only while indexing.
 * Ollama doesn't add task prefixes itself, so client.ts adds them.
 */

export class OllamaUnavailableError extends Error {}

export async function ollamaEmbedRaw(
  texts: string[],
  model: string,
  baseUrl: string,
): Promise<{ values: number[][]; tokens: number }> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, input: texts, truncate: true }),
    });
  } catch {
    throw new OllamaUnavailableError(
      `Ollama isn't reachable at ${baseUrl}. Start it (open the Ollama app or run "ollama serve") and try again.`,
    );
  }
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = String(json?.error ?? res.statusText);
    if (res.status === 404 || /not found|pull/i.test(msg)) {
      throw new Error(`Ollama doesn't have the model "${model}". Run: ollama pull ${model}`);
    }
    throw new Error(`Ollama embeddings ${res.status}: ${msg}`);
  }
  const values: number[][] = json.embeddings ?? [];
  return { values, tokens: Number(json.prompt_eval_count ?? 0) };
}
