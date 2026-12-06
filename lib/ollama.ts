// lib/ollama.ts
const OLLAMA_BASE = process.env.OLLAMA_BASE_URL || "http://localhost:11434";
const EMBED_MODEL = process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text";
const CHAT_MODEL = process.env.OLLAMA_CHAT_MODEL || "qwen3.5:4b";

/** Limite máximo de contexto para caber com segurança em container de 6 GB RAM. */
export const MAX_NUM_CTX = 16384;
export const DEFAULT_NUM_CTX = 8192;

export function clampNumCtx(numCtx?: number): number {
  if (typeof numCtx !== "number" || !Number.isFinite(numCtx) || numCtx <= 0) {
    return DEFAULT_NUM_CTX;
  }
  return Math.min(Math.floor(numCtx), MAX_NUM_CTX);
}

export interface ChatOptions {
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  temperature?: number;
  top_p?: number;
  repeat_penalty?: number;
  num_predict?: number;
  num_ctx?: number;
}

export async function generateEmbedding(text: string): Promise<number[]> {
  const res = await fetch(`${OLLAMA_BASE}/api/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: EMBED_MODEL, prompt: text }),
  });
  if (!res.ok) throw new Error(`Ollama embedding error: ${res.status}`);
  const data = await res.json();
  return data.embedding;
}

export async function* streamChat(
  messages: { role: string; content: string }[],
  options: ChatOptions = {},
): AsyncGenerator<string> {
  const baseUrl = (options.baseUrl || OLLAMA_BASE).replace(/\/+$/, "");
  const model = options.model || CHAT_MODEL;
  const timeoutMs = options.timeoutMs ?? 60000;
  const { baseUrl: _b, model: _m, timeoutMs: _t, ...ollamaOpts } = options;
  void _b;
  void _m;
  void _t;

  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      keep_alive: "30m",
      options: {
        temperature: 0,
        top_p: 0.8,
        repeat_penalty: 1.15,
        ...ollamaOpts,
        num_ctx: clampNumCtx(options.num_ctx),
      },
    }),
  });

  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 200);
    } catch {}
    if (res.body && !res.body.locked) {
      await res.body.cancel().catch(() => {});
    }
    throw new Error(`Ollama HTTP ${res.status}: ${detail || res.statusText}`);
  }

  const reader = res.body?.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const json = JSON.parse(line);
          if (json.message?.content) yield json.message.content;
        } catch {}
      }
    }
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      try {
        reader.releaseLock();
      } catch {}
    }
  }
}
