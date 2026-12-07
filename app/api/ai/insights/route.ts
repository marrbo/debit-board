import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { answerInsightsWithRag } from "@/lib/ai/insights-rag";
import { loadTenantInsightsSnapshot } from "@/lib/ai/insights-service";
import { resolveAiProfileForTenant } from "@/lib/connectors/connector-config-service";
import { streamWithAiProfile } from "@/lib/ai/ai-provider";

const InsightsQuerySchema = z.object({
  question: z.string().min(3).max(1000),
  teamId: z.string().optional(),
  q: z.string().optional(),
  range: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  project: z.string().optional(),
  repository: z.string().optional(),
});

/**
 * GET /api/ai/insights
 * Retorna panorama cruzado (Observações + APM + Hierarquia ASPM) e recomendações acionáveis.
 */
export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json(
      { error: "tenantId é obrigatório" },
      { status: 400 },
    );
  }

  const { searchParams } = new URL(req.url);
  const snapshot = await loadTenantInsightsSnapshot({
    tenantId,
    teamId: searchParams.get("teamId") || undefined,
    q: searchParams.get("q") || undefined,
    range: searchParams.get("range") || undefined,
    from: searchParams.get("from") || undefined,
    to: searchParams.get("to") || undefined,
    project: searchParams.get("project") || undefined,
    repository: searchParams.get("repository") || undefined,
  });

  return NextResponse.json({ data: snapshot });
}

/**
 * POST /api/ai/insights
 * Executa consulta contextual sobre observações, APM e hierarquia ASPM com recomendações acionáveis.
 */
export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json(
      { error: "tenantId é obrigatório" },
      { status: 400 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Payload JSON inválido" },
      { status: 400 },
    );
  }

  const parsed = InsightsQuerySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Dados inválidos", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const snapshot = await loadTenantInsightsSnapshot({
    tenantId,
    teamId: parsed.data.teamId,
    q: parsed.data.q,
    range: parsed.data.range,
    from: parsed.data.from,
    to: parsed.data.to,
    project: parsed.data.project,
    repository: parsed.data.repository,
  });

  const aiProfile = await resolveAiProfileForTenant(tenantId, "insights");
  const answer = await answerInsightsWithRag({
    question: parsed.data.question,
    snapshot,
    llmFn: async (systemPrompt, userPrompt) => {
      let out = "";
      for await (const chunk of streamWithAiProfile(
        aiProfile,
        [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        { num_ctx: 8192, temperature: 0.1, num_predict: 900 },
      )) {
        out += chunk;
      }
      return out.trim();
    },
  });

  return NextResponse.json({
    answer,
    snapshot,
  });
}
