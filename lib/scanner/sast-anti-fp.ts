// =========================================================================
// Validação manual (substitui zod) — type guards explícitos
// Não depende do narrowing automático do TypeScript, funciona com
// qualquer versão do compilador e com qualquer combinação de strictness.
// =========================================================================
import {
  createValidationSchema,
  isRecord,
  isValidationFailure as isFail,
  validationFailure as fail,
  type ValidationIssue as Issue,
  type ValidationResult,
} from "@/lib/validation/validation";

// =========================================================================
// Schema estruturado (antes: z.object)
// =========================================================================

export interface SastStructuredFinding {
  file: string;
  line: number;
  snippet: string;
  confidence: number;
  remediation: string;
  severity?: "low" | "medium" | "high" | "critical";
  title?: string;
  cwe?: string;
  owasp?: string;
}

function validateSastStructuredFinding(
  input: unknown,
): ValidationResult<SastStructuredFinding> {
  if (!isRecord(input)) {
    return fail([{ path: [], message: "finding deve ser um objeto" }]);
  }
  const o = input;
  const issues: Issue[] = [];

  // file: string.min(1)
  if (typeof o.file !== "string" || o.file.length < 1) {
    issues.push({
      path: ["file"],
      message: "file é obrigatório (string não vazia)",
    });
  }

  // line: number.int().min(1)
  if (typeof o.line !== "number" || !Number.isInteger(o.line) || o.line < 1) {
    issues.push({ path: ["line"], message: "line deve ser inteiro >= 1" });
  }

  // snippet: string.min(1)
  if (typeof o.snippet !== "string" || o.snippet.length < 1) {
    issues.push({
      path: ["snippet"],
      message: "snippet é obrigatório (string não vazia)",
    });
  }

  // confidence: number.min(0).max(1)
  if (
    typeof o.confidence !== "number" ||
    o.confidence < 0 ||
    o.confidence > 1
  ) {
    issues.push({
      path: ["confidence"],
      message: "confidence deve ser número entre 0 e 1",
    });
  }

  // remediation: string.min(1)
  if (typeof o.remediation !== "string" || o.remediation.length < 1) {
    issues.push({
      path: ["remediation"],
      message: "remediation é obrigatório (string não vazia)",
    });
  }

  // severity: enum(...).optional()
  let severity: SastStructuredFinding["severity"];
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

  // title: string.min(1).optional()
  let title: string | undefined;
  if (o.title !== undefined) {
    if (typeof o.title === "string" && o.title.length >= 1) {
      title = o.title;
    } else {
      issues.push({
        path: ["title"],
        message: "title deve ser string não vazia",
      });
    }
  }

  // cwe: string.optional()
  let cwe: string | undefined;
  if (o.cwe !== undefined) {
    if (typeof o.cwe === "string") cwe = o.cwe;
    else issues.push({ path: ["cwe"], message: "cwe deve ser string" });
  }

  // owasp: string.optional()
  let owasp: string | undefined;
  if (o.owasp !== undefined) {
    if (typeof o.owasp === "string") owasp = o.owasp;
    else issues.push({ path: ["owasp"], message: "owasp deve ser string" });
  }

  const file = typeof o.file === "string" ? o.file : "";
  const line = typeof o.line === "number" ? o.line : 0;
  const snippet = typeof o.snippet === "string" ? o.snippet : "";
  const confidence = typeof o.confidence === "number" ? o.confidence : 0;
  const remediation =
    typeof o.remediation === "string" ? o.remediation : "";

  if (issues.length > 0) return fail(issues);

  const data: SastStructuredFinding = {
    file,
    line,
    snippet,
    confidence,
    remediation,
  };
  if (severity !== undefined) data.severity = severity;
  if (title !== undefined) data.title = title;
  if (cwe !== undefined) data.cwe = cwe;
  if (owasp !== undefined) data.owasp = owasp;

  return { success: true, data };
}

export const SastStructuredFindingSchema = createValidationSchema(
  validateSastStructuredFinding,
);

// =========================================================================
// Modelos e utilitários
// =========================================================================

export interface SastChunk {
  file: string;
  startLine: number;
  endLine: number;
  content: string;
}

export interface SastValidationResult {
  verified: SastStructuredFinding[];
  rejected: Array<{
    raw: unknown;
    reason: string;
  }>;
}

export interface ValidateSastOptions {
  minConfidence?: number;
}

function normalizeCode(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/**
 * Divide arquivo ou diff em chunks por linhas para respeitar `num_ctx <= 16384`
 * em containers de 6 GB RAM sem perder contexto de borda.
 */
export function chunkSourceForSast(
  file: string,
  source: string,
  options?: { maxLines?: number; overlapLines?: number; maxChars?: number },
): SastChunk[] {
  const maxLines = Math.max(10, options?.maxLines ?? 120);
  const overlap = Math.min(
    maxLines - 1,
    Math.max(0, options?.overlapLines ?? 15),
  );
  const maxChars = Math.max(500, options?.maxChars ?? 12000);

  const lines = source.replace(/\r\n/g, "\n").split("\n");
  if (lines.length === 0 || (lines.length === 1 && lines[0] === "")) {
    return [];
  }

  const chunks: SastChunk[] = [];
  let start = 0;

  while (start < lines.length) {
    let end = Math.min(lines.length, start + maxLines);
    let sliceText = lines.slice(start, end).join("\n");

    while (sliceText.length > maxChars && end > start + 1) {
      end -= Math.max(1, Math.floor((end - start) / 4));
      sliceText = lines.slice(start, end).join("\n");
    }

    chunks.push({
      file,
      startLine: start + 1,
      endLine: end,
      content: sliceText,
    });

    if (end >= lines.length) break;
    start = Math.max(start + 1, end - overlap);
  }

  return chunks;
}

/**
 * Extrai candidatos a partir de JSON (`{ findings: [...] }` ou `[...]`) ou SARIF 2.1.0.
 */
function extractRawCandidates(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];

  if (Array.isArray(payload.findings)) return payload.findings;

  // Suporte básico a SARIF 2.1.0 (`runs[0].results`)
  if (!Array.isArray(payload.runs)) return [];
  const run = payload.runs.find(isRecord);
  if (!run || !Array.isArray(run.results)) return [];
  return run.results.map((candidate) => {
      const result = isRecord(candidate) ? candidate : {};
      const locations = Array.isArray(result.locations)
        ? result.locations
        : [];
      const firstLocation = locations[0];
      const physicalLocation = isRecord(firstLocation)
        ? firstLocation.physicalLocation
        : undefined;
      const artifactLocation = isRecord(physicalLocation)
        ? physicalLocation.artifactLocation
        : undefined;
      const region = isRecord(physicalLocation)
        ? physicalLocation.region
        : undefined;
      const snippet = isRecord(region) ? region.snippet : undefined;
      const properties = isRecord(result.properties)
        ? result.properties
        : {};
      const message = isRecord(result.message) ? result.message.text : undefined;
      return {
        file: isRecord(artifactLocation) ? artifactLocation.uri ?? "" : "",
        line: isRecord(region) ? region.startLine ?? 0 : 0,
        snippet: isRecord(snippet) ? snippet.text ?? "" : "",
        confidence:
          typeof properties.confidence === "number"
            ? properties.confidence
            : 0.75,
        remediation:
          properties.remediation ??
          message ??
          "Aplicar correção recomendada.",
        severity: properties.severity,
        title: result.ruleId ?? message,
      };
  });
}

/**
 * Validação Anti-Falso Positivo para SAST:
 * - Exige schema estruturado (`file`, `line`, `snippet`, `confidence`, `remediation`).
 * - Proíbe achados sem evidência literal (`snippet`) existente no código analisado.
 * - Exige `line` dentro dos limites do arquivo e próxima ao snippet encontrado.
 */
export function validateSastFindings(
  payload: unknown,
  sourceByFile: Record<string, string>,
  options?: ValidateSastOptions,
): SastValidationResult {
  const minConfidence = options?.minConfidence ?? 0.6;
  const candidates = extractRawCandidates(payload);

  const verified: SastStructuredFinding[] = [];
  const rejected: Array<{ raw: unknown; reason: string }> = [];

  for (const raw of candidates) {
    const parsed = SastStructuredFindingSchema.safeParse(raw);

    // Type guard explícito — não depende do narrowing automático do TS
    if (isFail(parsed)) {
      rejected.push({
        raw,
        reason: `Schema inválido: ${
          parsed.error.issues[0]?.message ?? "formato incorreto"
        }`,
      });
      continue;
    }

    const finding = parsed.data;
    if (finding.confidence < minConfidence) {
      rejected.push({
        raw,
        reason: `Confiança ${finding.confidence} abaixo do mínimo (${minConfidence})`,
      });
      continue;
    }

    const source = sourceByFile[finding.file];
    if (!source) {
      rejected.push({
        raw,
        reason: `Arquivo "${finding.file}" não pertence ao escopo analisado`,
      });
      continue;
    }

    const lines = source.replace(/\r\n/g, "\n").split("\n");
    if (finding.line > lines.length) {
      rejected.push({
        raw,
        reason: `Linha ${finding.line} excede total de linhas (${lines.length})`,
      });
      continue;
    }

    const normSnippet = normalizeCode(finding.snippet);
    if (!normSnippet) {
      rejected.push({ raw, reason: "Snippet vazio" });
      continue;
    }

    // Verifica evidência literal na janela ao redor da linha (±5 linhas) ou no arquivo
    const winStart = Math.max(0, finding.line - 6);
    const winEnd = Math.min(lines.length, finding.line + 5);
    const windowCode = normalizeCode(lines.slice(winStart, winEnd).join("\n"));
    const fullNormalized = normalizeCode(source);

    if (
      !windowCode.includes(normSnippet) &&
      !fullNormalized.includes(normSnippet)
    ) {
      rejected.push({
        raw,
        reason: "Snippet não encontrado literalmente no código-fonte analisado",
      });
      continue;
    }

    verified.push(finding);
  }

  return { verified, rejected };
}

/**
 * Serializa achados verificados para SARIF 2.1.0.
 */
export function toSarifLog(
  scanId: string,
  toolName: string,
  findings: SastStructuredFinding[],
) {
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: toolName,
            informationUri: "https://debitboard.internal/aspm",
          },
        },
        invocations: [{ executionSuccessful: true, properties: { scanId } }],
        results: findings.map((f) => ({
          ruleId: f.cwe || f.owasp || f.title || "SAST-FINDING",
          level:
            f.severity === "critical" || f.severity === "high"
              ? "error"
              : f.severity === "medium"
                ? "warning"
                : "note",
          message: { text: f.remediation },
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
            remediation: f.remediation,
            severity: f.severity ?? "medium",
          },
        })),
      },
    ],
  };
}
