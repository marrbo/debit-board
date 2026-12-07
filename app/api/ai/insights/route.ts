import { NextResponse, type NextRequest } from "next/server";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { answerInsightsWithRag } from "@/lib/ai/insights-rag";
import { loadTenantInsightsSnapshot } from "@/lib/ai/insights-service";
import { resolveAiProfileForTenant } from "@/lib/connectors/connector-config-service";
import { streamWithAiProfile } from "@/lib/ai/ai-provider";
import {
  isRecord,
  isValidationFailure as isFail,
  readString,
  validationFailure as fail,
  type ValidationIssue as Issue,
  type ValidationResult,
} from "@/lib/validation/validation";

interface InsightsQuery {
  question: string;
  teamId?: string;
  q?: string;
  range?: string;
  from?: string;
  to?: string;
  project?: string;
  repository?: string;
}

function validateInsightsQuery(
  input: unknown,
): ValidationResult<InsightsQuery> {
  if (!isRecord(input)) {
    return fail([{ path: [], message: "Payload inválido" }]);
  }
  const o = input;
  const issues: Issue[] = [];

  const question = readString(o.question, ["question"], issues, {
    required: true,
    minLength: 3,
    maxLength: 1000,
    message: "question deve ter entre 3 e 1000 caracteres",
  });
  const data: InsightsQuery = { question: question ?? "" };

  const optionalStringKeys = [
    "teamId",
    "q",
    "range",
    "from",
    "to",
    "project",
    "repository",
  ] as const;
  for (const key of optionalStringKeys) {
    const v = o[key];
    if (v !== undefined) {
      const parsed = readString(v, [key], issues, {
        message: `${key} deve ser string`,
      });
      if (parsed !== undefined) data[key] = parsed;
    }
  }

  if (issues.length > 0) return fail(issues);
  return { success: true, data };
}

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

  const parsed = validateInsightsQuery(body);
  if (isFail(parsed)) {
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

  return NextResponse.json({ answer, snapshot });
}
