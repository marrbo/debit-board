import { z } from "zod";
import { normalizeSeverity, type NormalizedSeverity } from "@/lib/connectors/connector-manifest";

export type ApmProvider = "datadog" | "dynatrace";
export type ApmSignalKind = "trace" | "log";
export type FindingLayer = "dast" | "sast" | "iast" | "sca";

export const ApmSignalInputSchema = z.object({
  provider: z.enum(["datadog", "dynatrace"]),
  kind: z.enum(["trace", "log"]),
  signalId: z.string().min(1),
  service: z.string().min(1),
  project: z.string().optional(),
  repository: z.string().optional(),
  endpoint: z.string().optional(),
  httpMethod: z.string().optional(),
  statusCode: z.number().int().optional(),
  severity: z.enum(["low", "medium", "high", "critical"]).default("medium"),
  message: z.string().min(1),
  stackTrace: z.string().optional(),
  tags: z.array(z.string()).default([]),
  observedAt: z.string().or(z.date()).optional(),
});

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

export function inferFindingLayer(rawOrigin?: string, category?: string): FindingLayer {
  const o = (rawOrigin ?? "").toLowerCase();
  const c = (category ?? "").toLowerCase();
  if (o === "zap" || c === "dast") return "dast";
  if (o === "trivy" || o === "snyk" || o === "dependency-track" || c === "sca") return "sca";
  if (o.includes("iast") || c === "iast") return "iast";
  return "sast";
}

export function normalizeApmSeverity(raw?: string, statusCode?: number): NormalizedSeverity {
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
        (signal.repository?.toLowerCase() === finding.repository.toLowerCase() ||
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
