import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { connectToDatabase } from "@/lib/mongodb";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { CicdPolicy } from "@/models/CicdPolicy";
import {
  DEFAULT_CICD_POLICY,
  evaluateBreakBuildPolicy,
  verifyWebhookSignature,
} from "@/lib/cicd/policy-evaluator";
import { toObjectId } from "@/lib/mongo-id";

const PrWebhookSchema = z.object({
  provider: z.enum(["azure-devops", "github", "gitlab"]).default("azure-devops"),
  tenantId: z.string().optional(),
  repository: z.string().trim().min(1),
  prId: z.string().trim().min(1),
  branch: z.string().trim().default("main"),
  commitSha: z.string().trim().optional(),
  strictGate: z.boolean().default(false),
  findings: z
    .array(
      z.object({
        title: z.string().min(1),
        severity: z.enum(["critical", "high", "medium", "low"]),
        file: z.string().optional(),
        line: z.number().int().min(1).optional(),
        confidence: z.number().min(0).max(1).optional(),
        remediation: z.string().optional(),
        cwe: z.string().optional(),
      }),
    )
    .default([]),
});

/**
 * POST /api/webhooks/pr
 * Avalia Pull Request contra a política CI/CD do Tenant e gera check + comentário Markdown.
 */
export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  let jsonBody: unknown = null;
  try {
    jsonBody = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }

  const parsed = PrWebhookSchema.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Payload inválido" },
      { status: 400 },
    );
  }

  const data = parsed.data;
  const headerTenant = req.headers.get("x-tenant-id");
  const signature =
    req.headers.get("x-hub-signature-256") ||
    req.headers.get("x-debitboard-signature");

  let tenantId = toObjectId(data.tenantId ?? headerTenant);
  if (!tenantId) {
    const auth = await requireSession();
    if (auth.ok === false) return auth.response;
    tenantId = getAuthTenantObjectId(auth, headerTenant);
  }
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant não identificado." }, { status: 400 });
  }

  await connectToDatabase();
  const policy = await CicdPolicy.findOne({ tenantId }).lean();

  if (policy?.webhookSecretHash && signature) {
    const valid = verifyWebhookSignature(rawBody, signature, policy.webhookSecretHash);
    if (!valid) {
      return NextResponse.json({ error: "Assinatura de webhook inválida." }, { status: 401 });
    }
  } else if (policy?.webhookSecretHash && !signature) {
    // Permite chamada autenticada pela sessão na UI/teste; bloqueia chamada externa sem assinatura
    const auth = await requireSession();
    if (auth.ok === false) {
      return NextResponse.json({ error: "Assinatura de webhook obrigatória." }, { status: 401 });
    }
  }

  const evaluation = evaluateBreakBuildPolicy(
    policy ?? DEFAULT_CICD_POLICY,
    data.findings,
    {
      repository: data.repository,
      prId: data.prId,
      branch: data.branch,
    },
  );

  const httpStatus = data.strictGate && evaluation.breakBuild ? 422 : 200;

  return NextResponse.json(
    {
      tenantId: String(tenantId),
      provider: data.provider,
      repository: data.repository,
      prId: data.prId,
      branch: data.branch,
      commitSha: data.commitSha ?? null,
      ...evaluation,
      postPrComment: policy?.postPrComment ?? true,
    },
    { status: httpStatus },
  );
}
