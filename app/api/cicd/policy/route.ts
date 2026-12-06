import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { connectToDatabase } from "@/lib/mongodb";
import { requireSession, requireRole, getAuthTenantObjectId } from "@/lib/api-auth";
import { CicdPolicy } from "@/models/CicdPolicy";
import { DEFAULT_CICD_POLICY, hashWebhookSecret } from "@/lib/cicd/policy-evaluator";

const UpdatePolicySchema = z.object({
  enabled: z.boolean().default(true),
  failOnSeverity: z.enum(["critical", "high", "medium", "low"]).default("high"),
  maxCritical: z.number().int().min(0).default(0),
  maxHigh: z.number().int().min(0).default(0),
  maxMedium: z.number().int().min(0).default(10),
  minConfidence: z.number().min(0).max(1).default(0.7),
  postPrComment: z.boolean().default(true),
  webhookSecret: z.string().trim().min(8).optional(),
});

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  await connectToDatabase();
  const policy = await CicdPolicy.findOne({ tenantId })
    .select("-webhookSecretHash")
    .lean();

  return NextResponse.json({
    tenantId: String(tenantId),
    policy: policy ?? {
      tenantId: String(tenantId),
      ...DEFAULT_CICD_POLICY,
      postPrComment: true,
    },
  });
}

export async function PUT(req: NextRequest) {
  const auth = await requireRole(["admin", "analyst"]);
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const parsed = UpdatePolicySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Política inválida" },
      { status: 400 },
    );
  }

  await connectToDatabase();

  const { webhookSecret, ...fields } = parsed.data;
  const updateDoc: Record<string, unknown> = {
    ...fields,
    updatedBy: auth.user.email || auth.user.sub,
  };
  if (webhookSecret) {
    updateDoc.webhookSecretHash = hashWebhookSecret(webhookSecret);
  }

  const saved = await CicdPolicy.findOneAndUpdate(
    { tenantId },
    { $set: updateDoc, $setOnInsert: { tenantId } },
    { upsert: true, new: true },
  )
    .select("-webhookSecretHash")
    .lean();

  return NextResponse.json({ policy: saved });
}
