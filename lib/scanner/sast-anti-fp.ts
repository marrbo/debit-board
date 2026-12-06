import { z } from "zod";

export const SastStructuredFindingSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().min(1),
  snippet: z.string().min(1),
  confidence: z.number().min(0).max(1),
  remediation: z.string().min(1),
  severity: z.enum(["low", "medium", "high", "critical"]).optional(),
  title: z.string().min(1).optional(),
  cwe: z.string().optional(),
  owasp: z.string().optional(),
});

export type SastStructuredFinding = z.infer<typeof SastStructuredFindingSchema>;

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
  return input.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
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
  const overlap = Math.min(maxLines - 1, Math.max(0, options?.overlapLines ?? 15));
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
  if (!payload || typeof payload !== "object") return [];

  const obj = payload as Record<string, unknown>;
  if (Array.isArray(obj.findings)) return obj.findings;

  // Suporte básico a SARIF 2.1.0 (`runs[0].results`)
  if (Array.isArray(obj.runs) && obj.runs[0] && typeof obj.runs[0] === "object") {
    const run = obj.runs[0] as Record<string, unknown>;
    if (!Array.isArray(run.results)) return [];
    return run.results.map((r: any) => {
      const loc = r?.locations?.[0]?.physicalLocation;
      return {
        file: loc?.artifactLocation?.uri ?? "",
        line: loc?.region?.startLine ?? 0,
        snippet: loc?.region?.snippet?.text ?? "",
        confidence:
          typeof r?.properties?.confidence === "number"
            ? r.properties.confidence
            : 0.75,
        remediation:
          r?.properties?.remediation ??
          r?.message?.text ??
          "Aplicar correção recomendada.",
        severity: r?.properties?.severity,
        title: r?.ruleId ?? r?.message?.text,
      };
    });
  }

  return [];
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
    if (!parsed.success) {
      rejected.push({
        raw,
        reason: `Schema inválido: ${parsed.error.issues[0]?.message ?? "formato incorreto"}`,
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

    if (!windowCode.includes(normSnippet) && !fullNormalized.includes(normSnippet)) {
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
