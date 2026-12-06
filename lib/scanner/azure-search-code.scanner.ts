// lib/scanner/azure-search-code.scanner.ts
// Adaptador do scanner SAST existente: Azure DevOps Search Code.
// Encapsula a lógica de lib/azureSearch.ts dentro da interface IScanner.

import { executeSearch } from "@/lib/azureSearch";
import type { Settings as AzureSettings } from "@/lib/types";
import type { IScanner, ScannerContext, ScannerExecutionResult, ScannerPatternResult, ScannerFinding, ScannerSettings } from "./scanner-interface";
import type { SearchItem } from "@/lib/types";

export class AzureSearchCodeScanner implements IScanner {
  readonly type = "sast" as const;
  readonly origin = "azure-search-code" as const;
  readonly label = "Azure Search Code";
  readonly description = "SAST via busca de código no Azure DevOps Repos";

  isAvailable(settings: ScannerSettings): boolean {
    return Boolean(settings.instanceUrl && settings.token);
  }

  async execute(context: ScannerContext): Promise<ScannerExecutionResult> {
    const { tenantId, settings, patterns } = context;
    const results: ScannerPatternResult[] = [];
    let totalOccurrences = 0;
    let failedPatterns = 0;
    const summaryMap = new Map<string, { project?: string; repository?: string; occurrences: number }>();

    const azureSettings = settings as unknown as AzureSettings;
    const ignoreTls = Boolean(settings.ignoreTls);

     
    const _tenantId = tenantId;

    for (const pattern of patterns) {
      const safeQuery =
        pattern.queryPattern || pattern.dbId || pattern.name || "azure-search";
      if (!pattern.queryPattern) {
        results.push({
          patternId: pattern._id.toString(),
          patternName: pattern.name,
          category: pattern.category,
          severity: pattern.severity,
          slaHours: pattern.slaHours,
          query: safeQuery,
          findings: [],
          error: "Pattern sem queryPattern configurado",
        });
        failedPatterns++;
        continue;
      }

      try {
        const response = await executeSearch(
          pattern.queryPattern,
          azureSettings,
          ignoreTls,
          _tenantId ? (_tenantId as any) : undefined,
        );

        if (response.error) {
          results.push({
            patternId: pattern._id.toString(),
            patternName: pattern.name,
            category: pattern.category,
            severity: pattern.severity,
            slaHours: pattern.slaHours,
            query: safeQuery,
            findings: [],
            error: response.error,
          });
          failedPatterns++;
          continue;
        }

        const findings: ScannerFinding[] = response.results.map((item: SearchItem) => {
          const key = `${item.project || ""}|${item.repository || ""}`;
          const entry = summaryMap.get(key) || { project: item.project || undefined, repository: item.repository || undefined, occurrences: 0 };
          entry.occurrences += item.hitCount || 0;
          summaryMap.set(key, entry);

          const firstHit = item.hits?.[0];

          return {
            filePath: item.path,
            fileName: item.fileName,
            project: item.project || "",
            repository: item.repository || "",
            branch: item.branch || "main",
            hitCount: item.hitCount || 0,
            hits: item.hits,
            snippet: firstHit?.codeSnippet ?? undefined,
            lineNumber: firstHit?.line ?? undefined,
          };
        });

        totalOccurrences += findings.length;

        results.push({
          patternId: pattern._id.toString(),
          patternName: pattern.name,
          category: pattern.category,
          severity: pattern.severity,
          slaHours: pattern.slaHours,
          query: pattern.queryPattern,
          findings,
        });
      } catch (err: any) {
        results.push({
          patternId: pattern._id.toString(),
          patternName: pattern.name,
          category: pattern.category,
          severity: pattern.severity,
          slaHours: pattern.slaHours,
          query: safeQuery,
          findings: [],
          error: err?.message || String(err),
        });
        failedPatterns++;
      }
    }

    return {
      totalOccurrences,
      patternCount: results.length,
      failedPatterns,
      patterns: results,
      summary: Array.from(summaryMap.entries()).map(([_, v]) => v),
    };
  }
}
