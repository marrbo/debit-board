// lib/scanner/zap.scanner.ts
// Adaptador do scanner DAST: OWASP ZAP (via container dedicado).
// Encapsula a lógica de lib/dast/zap-client.ts dentro da interface IScanner.

import { ZapClient, resolveZapConfig } from "@/lib/dast/zap-client";
import type { IScanner, ScannerContext, ScannerExecutionResult, ScannerPatternResult, ScannerFinding, ScannerSettings } from "./scanner-interface";

export class ZapScanner implements IScanner {
  readonly type = "dast" as const;
  readonly origin = "zap" as const;
  readonly label = "OWASP ZAP";
  readonly description = "DAST via OWASP ZAP (baseline scan de aplicações web)";

  private zapUrl: string;
  private zapApiKey: string;

  constructor(zapUrl?: string, zapApiKey?: string) {
    const resolved = resolveZapConfig();
    this.zapUrl = zapUrl || resolved.baseUrl;
    this.zapApiKey = zapApiKey || resolved.apiKey;
  }

  isAvailable(settings: ScannerSettings): boolean {
    return Boolean(settings.instanceUrl || this.zapUrl);
  }

  async execute(context: ScannerContext): Promise<ScannerExecutionResult> {
    const { settings, patterns } = context;
    const results: ScannerPatternResult[] = [];
    let totalOccurrences = 0;
    let failedPatterns = 0;

    const zapBaseUrl = (settings.instanceUrl as string) || this.zapUrl;
    const zapApiKey = (settings.token as string) || this.zapApiKey;

    const zap = new ZapClient(zapBaseUrl, zapApiKey);

    const targetUrl = (settings as any).targetUrl as string | undefined;
    if (!targetUrl) {
      for (const pattern of patterns) {
        results.push({
          patternId: pattern._id.toString(),
          patternName: pattern.name,
          category: pattern.category,
          severity: pattern.severity,
          slaHours: pattern.slaHours,
          findings: [],
          error: "targetUrl não configurado para scan DAST",
        });
        failedPatterns++;
      }
      return {
        totalOccurrences: 0,
        patternCount: results.length,
        failedPatterns,
        patterns: results,
      };
    }

    try {
      const alerts = await zap.runFullScan(targetUrl, Boolean(settings.ignoreTls));
      const projectLabel =
        (settings.projectName as string) || new URL(targetUrl).hostname;
      const repositoryLabel =
        (settings.repositoryName as string) || "Repositório não vinculado";

      let unclassifiedHits = 0;

      for (const alert of alerts) {
        const finding: ScannerFinding = {
          filePath: new URL(alert.url).pathname || "/",
          fileName: new URL(alert.url).pathname?.split("/").pop() || alert.url,
          project: projectLabel,
          repository: repositoryLabel,
          branch: "live",
          hitCount: 1,
          snippet: `**URL:** ${alert.url}\n\n**Evidência:** ${alert.evidence || "N/A"}\n\n**Parâmetro:** ${alert.param || "N/A"}`,
          lineNumber: undefined,
          severity: this.mapRisk(alert.risk),
        };

        let matched = false;
        for (const pattern of patterns) {
          if (
            pattern.externalIdCWE && alert.cweid && pattern.externalIdCWE.includes(alert.cweid)
          ) {
            let result = results.find(r => r.patternId === pattern._id.toString());
            if (!result) {
              result = {
                patternId: pattern._id.toString(),
                patternName: pattern.name,
                category: pattern.category,
                severity: pattern.severity,
                slaHours: pattern.slaHours,
                findings: [],
              };
              results.push(result);
            }
            result.findings.push(finding);
            totalOccurrences++;
            matched = true;
            break;
          }
        }

        if (!matched) {
          unclassifiedHits++;
          totalOccurrences++;
        }
      }

      if (unclassifiedHits > 0) {
        results.push({
          patternId: "",
          patternName: "ZAP Alerts (não classificados)",
          category: "DAST",
          severity: "medium",
          slaHours: 72,
          findings: [],
          error: undefined,
        });
      }

      const patternIdsInResults = new Set(results.map(r => r.patternId).filter(Boolean));
      for (const pattern of patterns) {
        if (!patternIdsInResults.has(pattern._id.toString())) {
          results.push({
            patternId: pattern._id.toString(),
            patternName: pattern.name,
            category: pattern.category,
            severity: pattern.severity,
            slaHours: pattern.slaHours,
            findings: [],
          });
        }
      }

    } catch (err: any) {
      for (const pattern of patterns) {
        results.push({
          patternId: pattern._id.toString(),
          patternName: pattern.name,
          category: pattern.category,
          severity: pattern.severity,
          slaHours: pattern.slaHours,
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
    };
  }

  private mapRisk(risk: string): "low" | "medium" | "high" | "critical" {
    switch (risk.toLowerCase()) {
      case "high": return "critical";
      case "medium": return "high";
      case "low": return "medium";
      default: return "low";
    }
  }
}
