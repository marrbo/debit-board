import { z } from "zod";
import { clampNumCtx, streamChat } from "@/lib/ollama";
import {
  AI_SAST_DOMAINS,
  AI_SAST_DOMAIN_LIST,
  type AiSastDomainSpec,
} from "@/lib/sast/ai-domains";
import type { AiSastDomain, PatternSeverity } from "@/types/IVulnerabilityPattern";

/** Limite de chunks/linhas por chamada ao modelo local (container 6 GB RAM). */
export const AI_SAST_MAX_CHUNK_CHARS = 3500;
export const AI_SAST_NUM_CTX = clampNumCtx(8192);

export interface AiSastSourceFile {
  filePath: string;
  content: string;
  project: string;
  repository: string;
  /** Opcional: linhas alteradas em PR/diff para pré-filtro ainda mais rápido. */
  changedLines?: number[];
}

export interface PreFilteredCandidate {
  file: AiSastSourceFile;
  domain: AiSastDomain;
  matchedLines: number[];
  excerpt: string;
}

export const AiSastFindingSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().min(1),
  snippet: z.string().min(1),
  cwe: z.string().min(1),
  owasp: z.string().min(1),
  cve: z.string().optional().nullable(),
  confidence: z.number().min(0).max(1),
  remediation: z.string().min(1),
  severity: z.enum(["low", "medium", "high", "critical"]).optional(),
  title: z.string().optional(),
});

export interface AiSastFinding {
  tenantId: string;
  project: string;
  repository: string;
  domain: AiSastDomain;
  title: string;
  severity: PatternSeverity;
  file: string;
  line: number;
  snippet: string;
  cwe: string;
  owasp: string;
  cve?: string;
  confidence: number;
  remediation: string;
  advisorySources: string[];
}

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: Array<{
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri: string;
        rules: Array<{
          id: string;
          name: string;
          shortDescription: { text: string };
          properties: { cwe: string; owasp: string; domain: string };
        }>;
      };
    };
    results: Array<{
      ruleId: string;
      level: "error" | "warning" | "note";
      message: { text: string };
      locations: Array<{
        physicalLocation: {
          artifactLocation: { uri: string };
          region: { startLine: number; snippet: { text: string } };
        };
      }>;
      properties: {
        confidence: number;
        cwe: string;
        owasp: string;
        cve?: string;
        remediation: string;
        project: string;
        repository: string;
      };
    }>;
  }>;
}

export interface AiSastProfileConfig {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface AiSastInferenceParams {
  domainSpec: AiSastDomainSpec;
  candidate: PreFilteredCandidate;
  advisoryContext: string;
  aiProfile?: AiSastProfileConfig;
}

export type AiSastInferenceFn = (params: AiSastInferenceParams) => Promise<string>;

export interface AiSastRunInput {
  tenantId: string;
  scope: "repository" | "project";
  project: string;
  repository?: string;
  files: AiSastSourceFile[];
  domains?: AiSastDomain[];
  minConfidence?: number;
  enableGlobalAdvisoryLookup?: boolean;
  aiProfile?: AiSastProfileConfig;
  inferenceFn?: AiSastInferenceFn;
}

export interface AiSastRunResult {
  tenantId: string;
  scope: "repository" | "project";
  project: string;
  repository?: string;
  scannedFilesCount: number;
  preFilteredCandidatesCount: number;
  discardedWithoutLiteralEvidence: number;
  findings: AiSastFinding[];
  sarif: SarifLog;
}

/**
 * Pré-filtro rápido (regex / diff) que seleciona apenas trechos relevantes
 * antes de acionar a inferência no modelo local (6 GB RAM).
 */
export function preFilterFiles(
  files: AiSastSourceFile[],
  domains?: AiSastDomain[],
): PreFilteredCandidate[] {
  const activeSpecs =
    domains && domains.length > 0
      ? domains.map((d) => AI_SAST_DOMAINS[d]).filter(Boolean)
      : AI_SAST_DOMAIN_LIST;

  const candidates: PreFilteredCandidate[] = [];

  for (const file of files) {
    if (!file.content || !file.filePath) continue;
    const lines = file.content.split(/\r?\n/);

    for (const spec of activeSpecs) {
      const matchedLines: number[] = [];

      for (let i = 0; i < lines.length; i++) {
        const lineNo = i + 1;
        if (
          file.changedLines &&
          file.changedLines.length > 0 &&
          !file.changedLines.includes(lineNo)
        ) {
          continue;
        }
        if (spec.preFilterRegex.test(lines[i])) {
          matchedLines.push(lineNo);
        }
      }

      // Também checa match no nome do arquivo para IaC / manifestos (Supply Chain)
      if (
        matchedLines.length === 0 &&
        spec.domain === "supply_chain_iac_cves" &&
        spec.preFilterRegex.test(file.filePath)
      ) {
        matchedLines.push(1);
      }

      if (matchedLines.length === 0) continue;

      // Extrai janela compacta ao redor das linhas candidatas para caber no ctx de 8k
      const firstLine = Math.max(1, matchedLines[0] - 8);
      const lastLine = Math.min(lines.length, matchedLines[matchedLines.length - 1] + 8);
      const excerpt = lines
        .slice(firstLine - 1, lastLine)
        .map((text, idx) => `${firstLine + idx}: ${text}`)
        .join("\n")
        .slice(0, AI_SAST_MAX_CHUNK_CHARS);

      candidates.push({
        file,
        domain: spec.domain,
        matchedLines,
        excerpt,
      });
    }
  }

  return candidates;
}

/**
 * Anti-falso positivo literal: exige que `snippet` exista literalmente
 * no arquivo analisado e que a linha esteja dentro dos limites válidos.
 */
export function verifyLiteralEvidence(
  finding: { line: number; snippet: string },
  sourceContent: string,
): boolean {
  if (!finding.snippet || !sourceContent) return false;
  const trimmedSnippet = finding.snippet.trim();
  if (trimmedSnippet.length < 3) return false;

  const lines = sourceContent.split(/\r?\n/);
  if (finding.line < 1 || finding.line > lines.length) return false;

  if (sourceContent.includes(trimmedSnippet)) return true;

  // Fallback seguro: verifica se alguma linha próxima contém o snippet normalizado
  const targetLine = lines[finding.line - 1] ?? "";
  return targetLine.trim().includes(trimmedSnippet);
}

/**
 * Consulta bases globais (OSV.dev / NVD / GitHub Advisory) com fallback seguro
 * quando offline ou em ambiente sem rede.
 */
export async function lookupGlobalAdvisories(
  cvesOrPackages: string[],
  enableNetwork = false,
): Promise<{ contextText: string; sources: string[] }> {
  const unique = Array.from(new Set(cvesOrPackages.filter(Boolean))).slice(0, 10);
  if (unique.length === 0) {
    return {
      contextText: "Bases de referência: OWASP Top 10 2021, CWE/MITRE, OSV, NVD, GHSA.",
      sources: ["OWASP-Top-10", "CWE-MITRE"],
    };
  }

  const sources = ["OWASP-Top-10", "CWE-MITRE", "OSV", "NVD", "GHSA"];
  if (!enableNetwork) {
    return {
      contextText: `Referências detectadas para correlação OSV/NVD/GHSA: ${unique.join(", ")}.`,
      sources,
    };
  }

  const resolved: string[] = [];
  for (const item of unique.slice(0, 3)) {
    if (!/^CVE-\d{4}-\d+$/i.test(item)) continue;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(item)}`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json()) as { id?: string; summary?: string };
        resolved.push(`${data.id ?? item}: ${data.summary ?? "Advisory OSV"}`);
      }
    } catch {
      // Fallback silencioso em caso de timeout/offline
    }
  }

  return {
    contextText:
      resolved.length > 0
        ? `Advisories OSV/NVD:\n${resolved.join("\n")}`
        : `Referências detectadas para correlação OSV/NVD/GHSA: ${unique.join(", ")}.`,
    sources,
  };
}

async function defaultLocalInference(params: AiSastInferenceParams): Promise<string> {
  const { domainSpec, candidate, advisoryContext, aiProfile } = params;
  const boundedExcerpt = candidate.excerpt.slice(0, AI_SAST_MAX_CHUNK_CHARS);
  const prompt = [
    `Arquivo: ${candidate.file.filePath}`,
    `Projeto: ${candidate.file.project} | Repositório: ${candidate.file.repository}`,
    `Domínio: ${domainSpec.label} (${domainSpec.owaspTop10.join(", ")})`,
    advisoryContext,
    "",
    "Retorne APENAS um JSON válido com array `findings`. Cada item deve conter exatamente:",
    `{ "file": string, "line": number, "snippet": string (trecho literal exato sem prefixo de número de linha), "cwe": string, "owasp": string, "cve": string | null, "confidence": number (0..1), "severity": "low"|"medium"|"high"|"critical", "title": string, "remediation": string }`,
    "Se não houver vulnerabilidade real, retorne `{ \"findings\": [] }`.",
    "",
    "Trecho pré-filtrado:",
    "```",
    boundedExcerpt,
    "```",
  ].join("\n");

  if (aiProfile && aiProfile.provider !== "ollama" && aiProfile.baseUrl) {
    const endpoint = `${aiProfile.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (aiProfile.apiKey) headers.Authorization = `Bearer ${aiProfile.apiKey}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        model: aiProfile.model,
        temperature: 0,
        max_tokens: 1024,
        messages: [
          { role: "system", content: domainSpec.systemPrompt },
          { role: "user", content: prompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`AI provider HTTP ${res.status}`);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? "";
  }

  let output = "";
  for await (const chunk of streamChat(
    [
      { role: "system", content: domainSpec.systemPrompt },
      { role: "user", content: prompt },
    ],
    {
      baseUrl: aiProfile?.baseUrl,
      model: aiProfile?.model,
      num_ctx: AI_SAST_NUM_CTX,
      temperature: 0,
      num_predict: 1024,
      timeoutMs: 45000,
    },
  )) {
    output += chunk;
  }
  return output;
}

function parseRawFindingsJson(raw: string): unknown[] {
  const cleaned = raw
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  const parsed = JSON.parse(cleaned) as unknown;
  if (Array.isArray(parsed)) return parsed;
  if (
    parsed &&
    typeof parsed === "object" &&
    "findings" in parsed &&
    Array.isArray((parsed as { findings: unknown[] }).findings)
  ) {
    return (parsed as { findings: unknown[] }).findings;
  }
  return [];
}

function severityToSarifLevel(severity: PatternSeverity): "error" | "warning" | "note" {
  if (severity === "critical" || severity === "high") return "error";
  if (severity === "medium") return "warning";
  return "note";
}

export function toSarifReport(findings: AiSastFinding[]): SarifLog {
  const rulesMap = new Map<
    string,
    {
      id: string;
      name: string;
      shortDescription: { text: string };
      properties: { cwe: string; owasp: string; domain: string };
    }
  >();

  for (const f of findings) {
    const ruleId = `${f.domain}:${f.cwe}`;
    if (!rulesMap.has(ruleId)) {
      rulesMap.set(ruleId, {
        id: ruleId,
        name: f.title,
        shortDescription: { text: `${f.title} (${f.cwe} / ${f.owasp})` },
        properties: { cwe: f.cwe, owasp: f.owasp, domain: f.domain },
      });
    }
  }

  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "Debit-Board AI SAST",
            version: "1.0.0",
            informationUri: "https://owasp.org/www-project-top-ten/",
            rules: Array.from(rulesMap.values()),
          },
        },
        results: findings.map((f) => ({
          ruleId: `${f.domain}:${f.cwe}`,
          level: severityToSarifLevel(f.severity),
          message: { text: `${f.title}: ${f.remediation}` },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.file },
                region: {
                  startLine: f.line,
                  snippet: { text: f.snippet },
                },
              },
            },
          ],
          properties: {
            confidence: f.confidence,
            cwe: f.cwe,
            owasp: f.owasp,
            cve: f.cve,
            remediation: f.remediation,
            project: f.project,
            repository: f.repository,
          },
        })),
      },
    ],
  };
}

/**
 * Executa varredura SAST com IA sobre um repositório ou um Azure Project inteiro.
 */
export async function runAiSastAnalysis(input: AiSastRunInput): Promise<AiSastRunResult> {
  if (!input.tenantId?.trim()) {
    throw new Error("tenantId é obrigatório para executar AI SAST.");
  }

  const minConfidence = input.minConfidence ?? 0.6;
  const scopedFiles =
    input.scope === "repository" && input.repository
      ? input.files.filter((f) => f.repository === input.repository)
      : input.files;

  const candidates = preFilterFiles(scopedFiles, input.domains).slice(0, 20);
  const inference = input.inferenceFn ?? defaultLocalInference;

  const findings: AiSastFinding[] = [];
  let discardedWithoutLiteralEvidence = 0;

  for (const candidate of candidates) {
    const domainSpec = AI_SAST_DOMAINS[candidate.domain];
    const cveMatches = candidate.file.content.match(/CVE-\d{4}-\d+/gi) ?? [];
    const advisory = await lookupGlobalAdvisories(
      cveMatches,
      Boolean(input.enableGlobalAdvisoryLookup),
    );

    let rawItems: unknown[] = [];
    try {
      const rawOutput = await inference({
        domainSpec,
        candidate,
        advisoryContext: advisory.contextText,
        aiProfile: input.aiProfile,
      });
      rawItems = parseRawFindingsJson(rawOutput);
    } catch {
      continue;
    }

    for (const item of rawItems) {
      const parsed = AiSastFindingSchema.safeParse(item);
      if (!parsed.success) continue;

      const f = parsed.data;
      if (f.confidence < minConfidence) continue;

      if (!verifyLiteralEvidence({ line: f.line, snippet: f.snippet }, candidate.file.content)) {
        discardedWithoutLiteralEvidence++;
        continue;
      }

      findings.push({
        tenantId: input.tenantId,
        project: candidate.file.project,
        repository: candidate.file.repository,
        domain: candidate.domain,
        title: f.title?.trim() || `${domainSpec.label} (${f.cwe})`,
        severity: f.severity ?? domainSpec.defaultSeverity,
        file: f.file,
        line: f.line,
        snippet: f.snippet,
        cwe: f.cwe,
        owasp: f.owasp,
        cve: f.cve ?? undefined,
        confidence: f.confidence,
        remediation: f.remediation,
        advisorySources: advisory.sources,
      });
    }
  }

  return {
    tenantId: input.tenantId,
    scope: input.scope,
    project: input.project,
    repository: input.repository,
    scannedFilesCount: scopedFiles.length,
    preFilteredCandidatesCount: candidates.length,
    discardedWithoutLiteralEvidence,
    findings,
    sarif: toSarifReport(findings),
  };
}
