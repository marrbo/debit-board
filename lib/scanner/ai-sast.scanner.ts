import type {
  IScanner,
  ScannerContext,
  ScannerExecutionResult,
  ScannerPatternResult,
  ScannerSettings,
} from "@/lib/scanner/scanner-interface";
import {
  runAiSastAnalysis,
  type AiSastSourceFile,
} from "@/lib/sast/ai-sast-engine";
import type { AiSastDomain } from "@/types/IVulnerabilityPattern";

/**
 * Adaptador IScanner para o Motor SAST com IA local (6 GB RAM / qwen3.5:4b).
 * Preserva compatibilidade com o pipeline de scan e isola regras `engine === "ai_sast"`.
 */
export class AiSastScanner implements IScanner {
  readonly type = "sast" as const;
  readonly origin = "ai-sast" as const;
  readonly label = "Debit-Board AI SAST";
  readonly description =
    "Motor SAST com IA local em 5 domínios especializados, pré-filtro rápido, correlação OSV/NVD/OWASP e anti-falso positivo literal.";

  isAvailable(settings: ScannerSettings): boolean {
    return Boolean(settings.ollamaBaseUrl || process.env.OLLAMA_BASE_URL || true);
  }

  async execute(context: ScannerContext): Promise<ScannerExecutionResult> {
    const files = (context.settings.files as AiSastSourceFile[] | undefined) ?? [];
    const scope =
      context.settings.scope === "project" ? "project" : "repository";
    const project = String(context.settings.project ?? "default");
    const repository = context.settings.repository
      ? String(context.settings.repository)
      : undefined;

    const aiPatterns = context.patterns.filter(
      (p) => p.enabled && !p.deprecated && (p.engine === "ai_sast" || p.origin === "ai-sast"),
    );

    const domains = Array.from(
      new Set(
        aiPatterns
          .map((p) => p.promptDomain)
          .filter((d): d is AiSastDomain => Boolean(d)),
      ),
    );

    const analysis = await runAiSastAnalysis({
      tenantId: context.tenantId,
      scope,
      project,
      repository,
      files,
      domains: domains.length > 0 ? domains : undefined,
    });

    const patternResults: ScannerPatternResult[] = aiPatterns.map((p) => {
      const matched = analysis.findings.filter(
        (f) => !p.promptDomain || f.domain === p.promptDomain,
      );
      return {
        patternId: String(p._id),
        patternName: p.name,
        category: p.category,
        severity: p.severity,
        slaHours: p.slaHours,
        query:
          p.preFilterRegex ||
          p.queryPattern ||
          p.dbId ||
          p.promptDomain ||
          p.name ||
          "ai-sast",
        findings: matched.map((m) => ({
          filePath: m.file,
          fileName: m.file.split("/").pop() ?? m.file,
          project: m.project,
          repository: m.repository,
          branch: String(context.settings.branch ?? "main"),
          hitCount: 1,
          snippet: m.snippet,
          lineNumber: m.line,
          severity: m.severity,
        })),
      };
    });

    const totalOccurrences = patternResults.reduce(
      (acc, pr) => acc + pr.findings.length,
      0,
    );

    return {
      totalOccurrences,
      patternCount: patternResults.length,
      failedPatterns: 0,
      patterns: patternResults,
      summary: [
        {
          project,
          repository,
          occurrences: totalOccurrences,
        },
      ],
    };
  }
}
