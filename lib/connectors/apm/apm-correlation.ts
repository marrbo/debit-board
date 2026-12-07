import {
  normalizeSeverity,
  type NormalizedSeverity,
} from "@/lib/connectors/connector-manifest";
import {
  createValidationSchema,
  isRecord,
  validationFailure as fail,
  type ValidationIssue as Issue,
  type ValidationResult,
} from "@/lib/validation/validation";

export type ApmProvider = "datadog" | "dynatrace";
export type ApmSignalKind = "trace" | "log";
export type FindingLayer = "dast" | "sast" | "iast" | "sca";

export interface ApmSignalInput {
  provider: ApmProvider;
  kind: ApmSignalKind;
  signalId: string;
  service: string;
  project?: string;
  repository?: string;
  endpoint?: string;
  httpMethod?: string;
  statusCode?: number;
  severity: "low" | "medium" | "high" | "critical";
  message: string;
  stackTrace?: string;
  tags: string[];
  observedAt?: string | Date;
}

function validateApmSignalInput(
  input: unknown,
): ValidationResult<ApmSignalInput> {
  if (!isRecord(input)) {
    return fail([{ path: [], message: "Payload inválido" }]);
  }
  const o = input;
  const issues: Issue[] = [];

  if (o.provider !== "datadog" && o.provider !== "dynatrace") {
    issues.push({ path: ["provider"], message: "provider inválido" });
  }
  if (o.kind !== "trace" && o.kind !== "log") {
    issues.push({ path: ["kind"], message: "kind inválido" });
  }
  if (typeof o.signalId !== "string" || o.signalId.length < 1) {
    issues.push({ path: ["signalId"], message: "signalId é obrigatório" });
  }
  if (typeof o.service !== "string" || o.service.length < 1) {
    issues.push({ path: ["service"], message: "service é obrigatório" });
  }
  if (typeof o.message !== "string" || o.message.length < 1) {
    issues.push({ path: ["message"], message: "message é obrigatório" });
  }

  let severity: ApmSignalInput["severity"] = "medium";
  if (o.severity !== undefined) {
    if (
      o.severity === "low" ||
      o.severity === "medium" ||
      o.severity === "high" ||
      o.severity === "critical"
    ) {
      severity = o.severity;
    } else {
      issues.push({ path: ["severity"], message: "severity inválido" });
    }
  }

  let tags: string[] = [];
  if (o.tags !== undefined) {
    if (Array.isArray(o.tags) && o.tags.every((t) => typeof t === "string")) {
      tags = o.tags.filter((tag): tag is string => typeof tag === "string");
    } else {
      issues.push({
        path: ["tags"],
        message: "tags deve ser array de strings",
      });
    }
  }

  if (o.statusCode !== undefined) {
    if (typeof o.statusCode !== "number" || !Number.isInteger(o.statusCode)) {
      issues.push({
        path: ["statusCode"],
        message: "statusCode deve ser inteiro",
      });
    }
  }

  const provider = o.provider;
  const kind = o.kind;
  const signalId = o.signalId;
  const service = o.service;
  const message = o.message;
  if (
    issues.length > 0 ||
    (provider !== "datadog" && provider !== "dynatrace") ||
    (kind !== "trace" && kind !== "log") ||
    typeof signalId !== "string" ||
    typeof service !== "string" ||
    typeof message !== "string"
  ) {
    return fail(issues);
  }

  const result: ApmSignalInput = { provider, kind, signalId, service, message, severity, tags };
  const optionalStrings = [
    "project",
    "repository",
    "endpoint",
    "httpMethod",
    "stackTrace",
  ] as const;
  for (const key of optionalStrings) {
    const value = o[key];
    if (typeof value === "string") result[key] = value;
  }
  if (typeof o.statusCode === "number") result.statusCode = o.statusCode;
  if (typeof o.observedAt === "string" || o.observedAt instanceof Date) {
    result.observedAt = o.observedAt;
  }
  return { success: true, data: result };
}

export const ApmSignalInputSchema = createValidationSchema(validateApmSignalInput);

// =====================================================================
// Modelos normalizados + correlação
// =====================================================================

export interface ApmSignalNormalized {
  tenantId: string;
  provider: ApmProvider;
  kind: ApmSignalKind;
  signalId: string;
  service: string;
  project?: string;
  repository?: string;
  endpoint?: string;
  httpMethod?: string;
  statusCode?: number;
  severity: NormalizedSeverity;
  message: string;
  stackTrace?: string;
  tags: string[];
  observedAt: Date;
}

export interface CorrelatableFinding {
  id: string;
  tenantId: string;
  source: FindingLayer;
  title: string;
  severity: NormalizedSeverity;
  project?: string;
  repository?: string;
  filePath?: string;
  url?: string;
  cve?: string;
  cwe?: string;
}

export interface ApmCorrelationMatch {
  signalId: string;
  provider: ApmProvider;
  kind: ApmSignalKind;
  service: string;
  findingId: string;
  findingSource: FindingLayer;
  findingTitle: string;
  confidence: number;
  matchReasons: string[];
  runtimeConfirmed: boolean;
}

export function inferFindingLayer(
  rawOrigin?: string,
  category?: string,
): FindingLayer {
  const o = (rawOrigin ?? "").toLowerCase();
  const c = (category ?? "").toLowerCase();
  if (o === "zap" || c === "dast") return "dast";
  if (o === "trivy" || o === "snyk" || o === "dependency-track" || c === "sca")
    return "sca";
  if (o.includes("iast") || c === "iast") return "iast";
  return "sast";
}

export function normalizeApmSeverity(
  raw?: string,
  statusCode?: number,
): NormalizedSeverity {
  if (typeof statusCode === "number" && statusCode >= 500) {
    return "high";
  }
  return normalizeSeverity(raw);
}

/**
 * Correlaciona Traces e Logs APM (Datadog/Dynatrace) com achados DAST, SAST, IAST e SCA,
 * garantindo isolamento estrito por `tenantId`.
 */
export function correlateApmSignalsWithFindings(
  tenantId: string,
  signals: ApmSignalNormalized[],
  findings: CorrelatableFinding[],
): ApmCorrelationMatch[] {
  if (!tenantId) return [];

  const tenantSignals = signals.filter((s) => s.tenantId === tenantId);
  const tenantFindings = findings.filter((f) => f.tenantId === tenantId);
  const matches: ApmCorrelationMatch[] = [];

  for (const signal of tenantSignals) {
    const endpointLower = (signal.endpoint ?? "").toLowerCase();
    const stackLower = (signal.stackTrace ?? "").toLowerCase();
    const msgLower = `${signal.message} ${signal.tags.join(" ")}`.toLowerCase();
    const serviceLower = signal.service.toLowerCase();

    for (const finding of tenantFindings) {
      const reasons: string[] = [];
      let score = 0;

      if (
        endpointLower &&
        finding.url &&
        finding.url.toLowerCase().includes(endpointLower)
      ) {
        reasons.push(`endpoint:${signal.endpoint}`);
        score += 0.45;
      }

      if (finding.filePath) {
        const fileName = finding.filePath.split("/").pop()?.toLowerCase() ?? "";
        if (
          (fileName && stackLower.includes(fileName)) ||
          (fileName && msgLower.includes(fileName))
        ) {
          reasons.push(`stacktrace:${fileName}`);
          score += 0.45;
        }
      }

      if (
        finding.repository &&
        (signal.repository?.toLowerCase() ===
          finding.repository.toLowerCase() ||
          serviceLower.includes(finding.repository.toLowerCase()))
      ) {
        reasons.push(`repository:${finding.repository}`);
        score += 0.25;
      }

      if (
        finding.project &&
        signal.project?.toLowerCase() === finding.project.toLowerCase()
      ) {
        reasons.push(`project:${finding.project}`);
        score += 0.15;
      }

      if (finding.cve && msgLower.includes(finding.cve.toLowerCase())) {
        reasons.push(`cve:${finding.cve}`);
        score += 0.5;
      }

      if (finding.cwe && msgLower.includes(finding.cwe.toLowerCase())) {
        reasons.push(`cwe:${finding.cwe}`);
        score += 0.35;
      }

      if (reasons.length === 0) continue;

      const confidence = Math.min(1, Number(score.toFixed(2)));
      if (confidence < 0.25) continue;

      const runtimeConfirmed =
        (typeof signal.statusCode === "number" && signal.statusCode >= 500) ||
        signal.severity === "high" ||
        signal.severity === "critical";

      matches.push({
        signalId: signal.signalId,
        provider: signal.provider,
        kind: signal.kind,
        service: signal.service,
        findingId: finding.id,
        findingSource: finding.source,
        findingTitle: finding.title,
        confidence,
        matchReasons: reasons,
        runtimeConfirmed,
      });
    }
  }

  return matches.sort((a, b) => b.confidence - a.confidence);
}
