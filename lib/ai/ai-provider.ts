import { clampNumCtx, streamChat, type ChatOptions } from "@/lib/ollama";
import type { ResolvedAiProfile } from "@/lib/connectors/connector-config-service";

export async function* streamWithAiProfile(
  profile: ResolvedAiProfile | null,
  messages: { role: string; content: string }[],
  options: ChatOptions = {},
): AsyncGenerator<string> {
  if (!profile || profile.provider === "ollama") {
    const isDefaultLocal =
      !profile ||
      (profile.baseUrl === (process.env.OLLAMA_BASE_URL || "http://localhost:11434").replace(/\/+$/, "") &&
        profile.model === (process.env.OLLAMA_CHAT_MODEL || "qwen3.5:4b"));

    if (isDefaultLocal) {
      yield* streamChat(messages, options);
      return;
    }

    const res = await fetch(`${profile.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: profile.model,
        messages,
        stream: true,
        keep_alive: "2h",
        options: {
          temperature: 0,
          top_p: 0.8,
          repeat_penalty: 1.15,
          ...options,
          num_ctx: clampNumCtx(options.num_ctx),
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`Ollama HTTP ${res.status}: ${res.statusText}`);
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
      if (reader) await reader.cancel().catch(() => {});
    }
    return;
  }

  // OpenAI-compatible /v1/chat/completions streaming
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (profile.apiKey) {
    headers.Authorization = `Bearer ${profile.apiKey}`;
  }

  const endpoint = profile.baseUrl.endsWith("/chat/completions")
    ? profile.baseUrl
    : `${profile.baseUrl}/chat/completions`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: profile.model,
      messages,
      stream: true,
      temperature: options.temperature ?? 0.1,
      max_tokens: options.num_predict ?? 1536,
    }),
  });

  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 200);
    } catch {}
    throw new Error(`OpenAI-compatible HTTP ${res.status}: ${detail || res.statusText}`);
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
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") return;
        try {
          const json = JSON.parse(payload);
          const delta = json.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) {
            yield delta;
          }
        } catch {}
      }
    }
  } finally {
    if (reader) await reader.cancel().catch(() => {});
  }
}
