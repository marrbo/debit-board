import { type NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import {
  requireSession,
  requireRole,
  getAuthTenantObjectId,
} from "@/lib/api-auth";
import { CicdPolicy } from "@/models/CicdPolicy";
import {
  DEFAULT_CICD_POLICY,
  hashWebhookSecret,
} from "@/lib/cicd/policy-evaluator";
import {
  isRecord,
  isValidationFailure as isFail,
  readNumber,
  readString,
  validationFailure as fail,
  type ValidationIssue as Issue,
  type ValidationResult,
} from "@/lib/validation/validation";

// =========================================================================
// Schema manual
// =========================================================================

type FailOnSeverity = "critical" | "high" | "medium" | "low";

interface UpdatePolicy {
  enabled: boolean;
  failOnSeverity: FailOnSeverity;
  maxCritical: number;
  maxHigh: number;
  maxMedium: number;
  minConfidence: number;
  postPrComment: boolean;
  webhookSecret?: string;
}

function validateUpdatePolicy(input: unknown): ValidationResult<UpdatePolicy> {
  if (!isRecord(input)) {
    return fail([{ path: [], message: "Payload inválido" }]);
  }
  const o = input;
  const issues: Issue[] = [];

  let enabled = true;
  if (o.enabled !== undefined) {
    if (typeof o.enabled === "boolean") enabled = o.enabled;
    else {
      issues.push({
        path: ["enabled"],
        message: "enabled deve ser booleano",
      });
    }
  }

  let failOnSeverity: FailOnSeverity = "high";
  if (o.failOnSeverity !== undefined) {
    if (
      o.failOnSeverity === "critical" ||
      o.failOnSeverity === "high" ||
      o.failOnSeverity === "medium" ||
      o.failOnSeverity === "low"
    ) {
      failOnSeverity = o.failOnSeverity;
    } else {
      issues.push({
        path: ["failOnSeverity"],
        message: "failOnSeverity inválido",
      });
    }
  }

  const intField = (key: string, def: number, min: number): number =>
    readNumber(o[key], [key], issues, {
      integer: true,
      min,
      message: `${key} deve ser inteiro >= ${min}`,
    }) ?? def;

  const maxCritical = intField("maxCritical", 0, 0);
  const maxHigh = intField("maxHigh", 0, 0);
  const maxMedium = intField("maxMedium", 10, 0);

  let minConfidence = 0.7;
  if (o.minConfidence !== undefined) {
    minConfidence =
      readNumber(o.minConfidence, ["minConfidence"], issues, {
        min: 0,
        max: 1,
        message: "minConfidence deve estar entre 0 e 1",
      }) ?? minConfidence;
  }

  let postPrComment = true;
  if (o.postPrComment !== undefined) {
    if (typeof o.postPrComment === "boolean") {
      postPrComment = o.postPrComment;
    } else {
      issues.push({
        path: ["postPrComment"],
        message: "postPrComment deve ser booleano",
      });
    }
  }

  let webhookSecret: string | undefined;
  if (o.webhookSecret !== undefined) {
    webhookSecret = readString(o.webhookSecret, ["webhookSecret"], issues, {
      required: true,
      minLength: 8,
      trim: true,
      message: "webhookSecret deve ter pelo menos 8 caracteres",
    });
  }

  if (issues.length > 0) return fail(issues);

  const data: UpdatePolicy = {
    enabled,
    failOnSeverity,
    maxCritical,
    maxHigh,
    maxMedium,
    minConfidence,
    postPrComment,
  };
  if (webhookSecret !== undefined) data.webhookSecret = webhookSecret;

  return { success: true, data };
}

// =========================================================================
// Handlers
// =========================================================================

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
  const parsed = validateUpdatePolicy(body);

  // 👇 Type guard explícito
  if (isFail(parsed)) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Política inválida" },
      { status: 400 },
    );
  }

  // Aqui parsed é OkReturn<UpdatePolicy>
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
