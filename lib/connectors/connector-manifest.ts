import crypto from "crypto";
import type { ConnectorCategory, ScannerOrigin } from "@/lib/scanner/scanner-interface";

export interface ConnectorManifest {
  id: string;
  version: string;
  name: string;
  vendor: string;
  category: ConnectorCategory;
  origin: ScannerOrigin;
  description: string;
  capabilities: string[];
  supportedOutputs: Array<"sarif" | "json" | "alerts" | "telemetry">;
  builtIn: boolean;
}

export const CONNECTOR_MANIFESTS: ConnectorManifest[] = [
  {
    id: "azure-search-code",
    version: "1.2.0",
    name: "Azure Code Search",
    vendor: "Microsoft Azure DevOps",
    category: "sast",
    origin: "azure-search-code",
    description: "Varredura estática baseada em Vulnerability Patterns nos repositórios Azure DevOps.",
    capabilities: ["pattern-search", "snippet-offset", "repo-link"],
    supportedOutputs: ["json"],
    builtIn: true,
  },
  {
    id: "owasp-zap",
    version: "2.17.0",
    name: "OWASP ZAP",
    vendor: "OWASP",
    category: "dast",
    origin: "zap",
    description: "Scanner dinâmico completo (Spider, AJAX Spider, Passive & Active Scan).",
    capabilities: ["spider", "ajax-spider", "active-scan", "auto-resolve"],
    supportedOutputs: ["alerts", "json"],
    builtIn: true,
  },
  {
    id: "ai-sast",
    version: "1.1.0",
    name: "Debit-Board AI Engine",
    vendor: "Debit-Board ASPM",
    category: "sast",
    origin: "ai-sast",
    description:
      "Motor de IA multi-perfil por tenant (Ollama 6 GB RAM local e endpoints padrão OpenAI) para SAST, Insights e Assistente Central.",
    capabilities: [
      "openai-compatible",
      "multi-profile",
      "local-6gb-ollama",
      "chunking",
      "anti-fp-literal",
      "sarif-2.1",
    ],
    supportedOutputs: ["sarif", "json"],
    builtIn: true,
  },
  {
    id: "sonarqube",
    version: "1.0.0",
    name: "SonarQube Connector",
    vendor: "SonarSource",
    category: "sast",
    origin: "sonarqube",
    description: "Importação de issues SAST, code smells e hotspots via API SonarQube.",
    capabilities: ["sast-import", "quality-gate"],
    supportedOutputs: ["json", "sarif"],
    builtIn: false,
  },
  {
    id: "trivy",
    version: "1.0.0",
    name: "Trivy SCA & Container",
    vendor: "Aqua Security",
    category: "container",
    origin: "trivy",
    description: "Análise de dependências SCA, CVEs e imagens de container.",
    capabilities: ["sca", "cve", "container-image", "sbom"],
    supportedOutputs: ["sarif", "json"],
    builtIn: false,
  },
  {
    id: "snyk",
    version: "1.0.0",
    name: "Snyk Security",
    vendor: "Snyk",
    category: "sca",
    origin: "snyk",
    description: "Correlação de vulnerabilidades em pacotes open-source e IaC.",
    capabilities: ["sca", "iac", "pr-checks"],
    supportedOutputs: ["sarif", "json"],
    builtIn: false,
  },
  {
    id: "datadog-security",
    version: "1.0.0",
    name: "Datadog AppSec & APM",
    vendor: "Datadog",
    category: "apm",
    origin: "datadog",
    description: "Ingestão de traces, logs e sinais runtime correlacionados com achados SAST/DAST.",
    capabilities: ["traces", "logs", "runtime-correlation"],
    supportedOutputs: ["telemetry", "json"],
    builtIn: false,
  },
  {
    id: "dynatrace-appsec",
    version: "1.0.0",
    name: "Dynatrace AppSec",
    vendor: "Dynatrace",
    category: "apm",
    origin: "dynatrace",
    description: "Correlação de vulnerabilidades runtime Davis/AppSec e observabilidade por serviço.",
    capabilities: ["traces", "logs", "runtime-correlation"],
    supportedOutputs: ["telemetry", "json"],
    builtIn: false,
  },
];

export type NormalizedSeverity = "critical" | "high" | "medium" | "low";

export interface RawConnectorFinding {
  title: string;
  severity?: string;
  file?: string;
  line?: number;
  snippet?: string;
  url?: string;
  cve?: string;
  cwe?: string;
  remediation?: string;
  confidence?: number;
  project?: string;
  repository?: string;
}

export interface NormalizedFinding {
  tenantId: string;
  category: ConnectorCategory;
  origin: ScannerOrigin;
  connectorVersion: string;
  severity: NormalizedSeverity;
  title: string;
  file?: string;
  line?: number;
  snippet?: string;
  url?: string;
  cve?: string;
  cwe?: string;
  remediation?: string;
  confidence: number;
  project?: string;
  repository?: string;
  fingerprint: string;
}

export function normalizeSeverity(raw?: string): NormalizedSeverity {
  const s = (raw ?? "medium").toLowerCase().trim();
  if (s === "critical" || s === "blocker" || s === "erro" || s === "4") return "critical";
  if (s === "high" || s === "major" || s === "error" || s === "3") return "high";
  if (s === "low" || s === "info" || s === "informational" || s === "minor" || s === "1") {
    return "low";
  }
  return "medium";
}

export function computeFindingFingerprint(input: {
  tenantId: string;
  origin: ScannerOrigin;
  title: string;
  file?: string;
  line?: number;
  url?: string;
  cve?: string;
}): string {
  const canonical = [
    input.tenantId,
    input.origin,
    input.title.trim(),
    input.file ?? "",
    String(input.line ?? ""),
    input.url ?? "",
    input.cve ?? "",
  ].join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

/**
 * Normaliza achado heterogêneo de qualquer conector para o modelo canônico ASPM.
 */
export function normalizeConnectorFinding(params: {
  tenantId: string;
  manifest: Pick<ConnectorManifest, "category" | "origin" | "version">;
  raw: RawConnectorFinding;
}): NormalizedFinding {
  const { tenantId, manifest, raw } = params;
  const severity = normalizeSeverity(raw.severity);
  const fingerprint = computeFindingFingerprint({
    tenantId,
    origin: manifest.origin,
    title: raw.title,
    file: raw.file,
    line: raw.line,
    url: raw.url,
    cve: raw.cve,
  });

  return {
    tenantId,
    category: manifest.category,
    origin: manifest.origin,
    connectorVersion: manifest.version,
    severity,
    title: raw.title.trim(),
    file: raw.file,
    line: raw.line,
    snippet: raw.snippet,
    url: raw.url,
    cve: raw.cve,
    cwe: raw.cwe,
    remediation: raw.remediation,
    confidence: typeof raw.confidence === "number" ? raw.confidence : 0.8,
    project: raw.project,
    repository: raw.repository,
    fingerprint,
  };
}

export function normalizeFindingsBatch(params: {
  tenantId: string;
  connectorId: string;
  findings: RawConnectorFinding[];
}): NormalizedFinding[] {
  const manifest =
    CONNECTOR_MANIFESTS.find((m) => m.id === params.connectorId) ??
    CONNECTOR_MANIFESTS[0];
  return params.findings.map((raw) =>
    normalizeConnectorFinding({
      tenantId: params.tenantId,
      manifest,
      raw,
    }),
  );
}
