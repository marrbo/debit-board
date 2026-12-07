import { type NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { CicdPolicy } from "@/models/CicdPolicy";
import {
  DEFAULT_CICD_POLICY,
  evaluateBreakBuildPolicy,
  verifyWebhookSignature,
} from "@/lib/cicd/policy-evaluator";
import { toObjectId } from "@/lib/mongo-id";
import {
  isRecord,
  isValidationFailure as isFail,
  validationFailure as fail,
  type ValidationIssue as Issue,
  type ValidationResult,
} from "@/lib/validation/validation";

type Severity = "critical" | "high" | "medium" | "low";

interface PrFinding {
  title: string;
  severity: Severity;
  file?: string;
  line?: number;
  confidence?: number;
  remediation?: string;
  cwe?: string;
}

interface PrWebhook {
  provider: "azure-devops" | "github" | "gitlab";
  tenantId?: string;
  repository: string;
  prId: string;
  branch: string;
  commitSha?: string;
  strictGate: boolean;
  findings: PrFinding[];
}

function validatePrWebhook(input: unknown): ValidationResult<PrWebhook> {
  if (!isRecord(input)) {
    return fail([{ path: [], message: "JSON inválido" }]);
  }
  const o = input;
  const issues: Issue[] = [];

  let provider: PrWebhook["provider"] = "azure-devops";
  if (o.provider !== undefined) {
    if (
      o.provider === "azure-devops" ||
      o.provider === "github" ||
      o.provider === "gitlab"
    ) {
      provider = o.provider;
    } else {
      issues.push({ path: ["provider"], message: "provider inválido" });
    }
  }

  let tenantId: string | undefined;
  if (o.tenantId !== undefined) {
    if (typeof o.tenantId === "string") tenantId = o.tenantId;
    else
      issues.push({ path: ["tenantId"], message: "tenantId deve ser string" });
  }

  let repository = "";
  if (typeof o.repository === "string") repository = o.repository.trim();
  if (!repository) {
    issues.push({ path: ["repository"], message: "repository é obrigatório" });
  }

  let prId = "";
  if (typeof o.prId === "string") prId = o.prId.trim();
  else if (typeof o.prId === "number") prId = String(o.prId);
  if (!prId) {
    issues.push({ path: ["prId"], message: "prId é obrigatório" });
  }

  let branch = "main";
  if (o.branch !== undefined) {
    if (typeof o.branch === "string") {
      const t = o.branch.trim();
      if (t.length < 1)
        issues.push({ path: ["branch"], message: "branch inválido" });
      else branch = t;
    } else {
      issues.push({ path: ["branch"], message: "branch deve ser string" });
    }
  }

  let commitSha: string | undefined;
  if (o.commitSha !== undefined) {
    if (typeof o.commitSha === "string") commitSha = o.commitSha.trim();
    else
      issues.push({
        path: ["commitSha"],
        message: "commitSha deve ser string",
      });
  }

  let strictGate = false;
  if (o.strictGate !== undefined) {
    if (typeof o.strictGate === "boolean") strictGate = o.strictGate;
    else {
      issues.push({
        path: ["strictGate"],
        message: "strictGate deve ser booleano",
      });
    }
  }

  const findings: PrFinding[] = [];
  if (o.findings !== undefined) {
    if (!Array.isArray(o.findings)) {
      issues.push({ path: ["findings"], message: "findings deve ser array" });
    } else {
      o.findings.forEach((raw, i) => {
        if (!isRecord(raw)) {
          issues.push({
            path: ["findings", String(i)],
            message: "finding deve ser objeto",
          });
          return;
        }
        const r = raw;
        const title = r.title;
        const severity = r.severity;
        if (typeof title !== "string" || title.length < 1) {
          issues.push({
            path: ["findings", String(i), "title"],
            message: "title é obrigatório",
          });
        }
        if (
          severity !== "critical" &&
          severity !== "high" &&
          severity !== "medium" &&
          severity !== "low"
        ) {
          issues.push({
            path: ["findings", String(i), "severity"],
            message: "severity inválido",
          });
        }
        if (r.file !== undefined && typeof r.file !== "string") {
          issues.push({
            path: ["findings", String(i), "file"],
            message: "file deve ser string",
          });
        }
        if (r.line !== undefined) {
          if (
            typeof r.line !== "number" ||
            !Number.isInteger(r.line) ||
            r.line < 1
          ) {
            issues.push({
              path: ["findings", String(i), "line"],
              message: "line deve ser inteiro >= 1",
            });
          }
        }
        if (r.confidence !== undefined) {
          if (
            typeof r.confidence !== "number" ||
            r.confidence < 0 ||
            r.confidence > 1
          ) {
            issues.push({
              path: ["findings", String(i), "confidence"],
              message: "confidence deve estar entre 0 e 1",
            });
          }
        }
        if (r.remediation !== undefined && typeof r.remediation !== "string") {
          issues.push({
            path: ["findings", String(i), "remediation"],
            message: "remediation deve ser string",
          });
        }
        if (r.cwe !== undefined && typeof r.cwe !== "string") {
          issues.push({
            path: ["findings", String(i), "cwe"],
            message: "cwe deve ser string",
          });
        }

        const findingSeverity: Severity =
          severity === "critical" ||
          severity === "high" ||
          severity === "medium" ||
          severity === "low"
            ? severity
            : "low";
        const finding: PrFinding = {
          title: typeof title === "string" ? title : "",
          severity: findingSeverity,
        };
        if (typeof r.file === "string") finding.file = r.file;
        if (typeof r.line === "number") finding.line = r.line;
        if (typeof r.confidence === "number") finding.confidence = r.confidence;
        if (typeof r.remediation === "string")
          finding.remediation = r.remediation;
        if (typeof r.cwe === "string") finding.cwe = r.cwe;
        findings.push(finding);
      });
    }
  }

  if (issues.length > 0) return fail(issues);

  const data: PrWebhook = {
    provider,
    repository,
    prId,
    branch,
    strictGate,
    findings,
  };
  if (tenantId !== undefined) data.tenantId = tenantId;
  if (commitSha !== undefined) data.commitSha = commitSha;

  return { success: true, data };
}

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  let jsonBody: unknown = null;
  try {
    jsonBody = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }

  const parsed = validatePrWebhook(jsonBody);
  if (isFail(parsed)) {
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
  const bodyTenantId = data.tenantId ? toObjectId(data.tenantId) : null;
  const headerTenantId = headerTenant ? toObjectId(headerTenant) : null;
  if (
    (data.tenantId && !bodyTenantId) ||
    (headerTenant && !headerTenantId) ||
    (bodyTenantId &&
      headerTenantId &&
      !bodyTenantId.equals(headerTenantId))
  ) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  let tenantId = bodyTenantId ?? headerTenantId;
  if (!signature) {
    const auth = await requireSession();
    if (auth.ok === false) return auth.response;
    const authenticatedTenantId = getAuthTenantObjectId(auth, headerTenant);
    if (
      !authenticatedTenantId ||
      (bodyTenantId && !bodyTenantId.equals(authenticatedTenantId))
    ) {
      return NextResponse.json(
        { error: "Tenant não autorizado." },
        { status: 403 },
      );
    }
    tenantId = authenticatedTenantId;
  }
  if (!tenantId) {
    return NextResponse.json(
      { error: "Tenant não identificado." },
      { status: 400 },
    );
  }

  await connectToDatabase();
  const policy = await CicdPolicy.findOne({ tenantId }).lean();

  if (signature && !policy?.webhookSecretHash) {
    return NextResponse.json(
      { error: "Webhook sem segredo configurado para este Tenant." },
      { status: 401 },
    );
  }

  if (policy?.webhookSecretHash && signature) {
    const valid = verifyWebhookSignature(
      rawBody,
      signature,
      policy.webhookSecretHash,
    );
    if (!valid) {
      return NextResponse.json(
        { error: "Assinatura de webhook inválida." },
        { status: 401 },
      );
    }
  }

  const evaluation = evaluateBreakBuildPolicy(
    policy ?? DEFAULT_CICD_POLICY,
    data.findings,
    { repository: data.repository, prId: data.prId, branch: data.branch },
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
