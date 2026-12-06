import crypto from "crypto";
import type { BreakBuildSeverity } from "@/types/ICicdPolicy";

export interface PolicyEvaluationInput {
  enabled: boolean;
  failOnSeverity: BreakBuildSeverity;
  maxCritical: number;
  maxHigh: number;
  maxMedium: number;
  minConfidence?: number;
}

export interface PolicyFindingInput {
  title: string;
  severity: BreakBuildSeverity;
  file?: string;
  line?: number;
  confidence?: number;
  remediation?: string;
  cwe?: string;
}

export interface PolicyEvaluationResult {
  breakBuild: boolean;
  status: "failed" | "passed";
  counts: Record<BreakBuildSeverity, number>;
  evaluatedCount: number;
  ignoredLowConfidenceCount: number;
  reasons: string[];
  checkTitle: string;
  commentMarkdown: string;
}

const SEVERITY_WEIGHT: Record<BreakBuildSeverity, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export const DEFAULT_CICD_POLICY: PolicyEvaluationInput = {
  enabled: true,
  failOnSeverity: "high",
  maxCritical: 0,
  maxHigh: 0,
  maxMedium: 10,
  minConfidence: 0.7,
};

/**
 * Avalia política de Break Build do Tenant sobre achados de PR/Pipeline.
 */
export function evaluateBreakBuildPolicy(
  policy: PolicyEvaluationInput,
  findings: PolicyFindingInput[],
  meta?: { repository?: string; prId?: string; branch?: string },
): PolicyEvaluationResult {
  const minConf = policy.minConfidence ?? 0.7;
  const counts: Record<BreakBuildSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };

  let ignoredLowConfidenceCount = 0;
  const verifiedFindings: PolicyFindingInput[] = [];

  for (const f of findings) {
    if (typeof f.confidence === "number" && f.confidence < minConf) {
      ignoredLowConfidenceCount += 1;
      continue;
    }
    counts[f.severity] += 1;
    verifiedFindings.push(f);
  }

  const reasons: string[] = [];
  if (policy.enabled) {
    const threshold = SEVERITY_WEIGHT[policy.failOnSeverity];
    if (counts.critical > policy.maxCritical && SEVERITY_WEIGHT.critical >= threshold) {
      reasons.push(
        `Críticas (${counts.critical}) excedem o limite (${policy.maxCritical})`,
      );
    }
    if (counts.high > policy.maxHigh && SEVERITY_WEIGHT.high >= threshold) {
      reasons.push(`Altas (${counts.high}) excedem o limite (${policy.maxHigh})`);
    }
    if (counts.medium > policy.maxMedium && SEVERITY_WEIGHT.medium >= threshold) {
      reasons.push(
        `Médias (${counts.medium}) excedem o limite (${policy.maxMedium})`,
      );
    }
    if (policy.failOnSeverity === "low" && counts.low > 0) {
      reasons.push(`Baixas (${counts.low}) bloqueadas pela política failOnSeverity=low`);
    }
  }

  const breakBuild = policy.enabled && reasons.length > 0;
  const status = breakBuild ? "failed" : "passed";
  const checkTitle = breakBuild
    ? `Debit-Board ASPM Gate: BLOCKED (${reasons.length} violação(ões))`
    : `Debit-Board ASPM Gate: PASSED (${verifiedFindings.length} achado(s) avaliado(s))`;

  const commentMarkdown = formatPrCommentMarkdown({
    status,
    counts,
    reasons,
    findings: verifiedFindings.slice(0, 10),
    meta,
  });

  return {
    breakBuild,
    status,
    counts,
    evaluatedCount: verifiedFindings.length,
    ignoredLowConfidenceCount,
    reasons,
    checkTitle,
    commentMarkdown,
  };
}

export function formatPrCommentMarkdown(input: {
  status: "failed" | "passed";
  counts: Record<BreakBuildSeverity, number>;
  reasons: string[];
  findings: PolicyFindingInput[];
  meta?: { repository?: string; prId?: string; branch?: string };
}): string {
  const badge = input.status === "failed" ? "❌ **BREAK BUILD**" : "✅ **APROVADO**";
  const scope = [input.meta?.repository, input.meta?.branch, input.meta?.prId ? `PR #${input.meta.prId}` : null]
    .filter(Boolean)
    .join(" · ");

  const lines = [
    `### 🛡️ Debit-Board ASPM Security Gate — ${badge}`,
    scope ? `> Escopo: \`${scope}\`` : "",
    "",
    "| Critical | High | Medium | Low |",
    "| :---: | :---: | :---: | :---: |",
    `| ${input.counts.critical} | ${input.counts.high} | ${input.counts.medium} | ${input.counts.low} |`,
  ].filter(Boolean);

  if (input.reasons.length > 0) {
    lines.push("", "**Motivos do bloqueio:**");
    for (const r of input.reasons) lines.push(`- ${r}`);
  }

  if (input.findings.length > 0) {
    lines.push("", "**Principais achados verificados:**");
    for (const f of input.findings) {
      const loc = f.file ? `\`${f.file}${f.line ? `:${f.line}` : ""}\`` : "alvo";
      lines.push(
        `- **[${f.severity.toUpperCase()}]** ${f.title} em ${loc}${f.remediation ? ` — _${f.remediation}_` : ""}`,
      );
    }
  }

  return lines.join("\n");
}

export function hashWebhookSecret(secret: string): string {
  return crypto.createHash("sha256").update(secret).digest("hex");
}

/**
 * Valida assinatura HMAC-SHA256 (`sha256=<hex>`) ou segredo direto via timingSafeEqual.
 */
export function verifyWebhookSignature(
  payloadRaw: string,
  signatureHeader: string | null,
  expectedSecretHash: string,
  rawSecretForHmac?: string | null,
): boolean {
  if (!signatureHeader) return false;
  if (rawSecretForHmac && signatureHeader.startsWith("sha256=")) {
    const expectedHmac =
      "sha256=" +
      crypto.createHmac("sha256", rawSecretForHmac).update(payloadRaw).digest("hex");
    const a = Buffer.from(signatureHeader);
    const b = Buffer.from(expectedHmac);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const providedHash = hashWebhookSecret(signatureHeader);
  const a = Buffer.from(providedHash);
  const b = Buffer.from(expectedSecretHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
