// lib/scanner/scan-orchestrator.ts
// Orquestra a execução de scans usando a abstração de scanner (Strategy).

import mongoose from "mongoose";
import {
  connectToDatabase,
  insertManyBatched,
  bulkWriteBatched,
} from "@/lib/mongodb";
import { Scan, buildScanId } from "@/models/Scan";
import { Observation } from "@/models/Observation";
import { VulnerabilityPattern } from "@/models/VulnerabilityPattern";
import { SASTScanResult } from "@/models/SASTScanResult";
import { toObjectId } from "@/lib/mongo-id";
import type {
  IScanner,
  ScannerContext,
  ScannerExecutionResult,
  ScannerType,
  ScannerOrigin,
} from "./scanner-interface";
import type { RiskFinding } from "@/lib/risk";
import { getScannerByOrigin } from "./scanner-registry";

function observationKey(
  patternId: string,
  project: string,
  repository: string,
  filePath: string,
): string {
  return `${patternId}|${project}|${repository}|${filePath}`;
}

function pickSurvivor(current: any, challenger: any): boolean {
  const currentActive = current.status === "open";
  const challengerActive = challenger.status === "open";
  if (currentActive !== challengerActive) return currentActive;
  return (
    new Date(current.firstSeen).getTime() <=
    new Date(challenger.firstSeen).getTime()
  );
}

export interface ScanOrchestratorOptions {
  tenantId: string;
  type: ScannerType;
  origin: ScannerOrigin;
  settings: Record<string, unknown>;
  patternIds?: string[];
  rerunOfScanId?: string | null;
  mode?: "full" | "failed";
  profileId?: string | null;
  targetUrl?: string;
}

export interface ScanOrchestratorResult {
  scanId: string;
  scanNumber: string;
  status: "completed" | "failed";
  totalOccurrences: number;
  patternCount: number;
  failedPatterns: number;
  risk: { score: number; band: string };
  newObservations: number;
  updatedObservations: number;
  resolvedObservations: number;
  reopenedObservations: number;
  duplicatesMerged: number;
  executionTimeMs: number;
}

export class ScanOrchestrator {
  private tenantId: string;
  private tenantObjectId: mongoose.Types.ObjectId;
  private type: ScannerType;
  private origin: ScannerOrigin;
  private settings: Record<string, unknown>;
  private scanner: IScanner | null;

  constructor(options: ScanOrchestratorOptions) {
    this.tenantId = options.tenantId;
    this.tenantObjectId = toObjectId(options.tenantId)!;
    this.type = options.type;
    this.origin = options.origin;
    this.settings = {
      ...options.settings,
      ...(options.targetUrl ? { targetUrl: options.targetUrl } : {}),
    };
    this.scanner = getScannerByOrigin(options.origin) ?? null;
  }
  async run(): Promise<ScanOrchestratorResult> {
    await connectToDatabase();

    if (!this.scanner) {
      throw new Error(`Scanner não encontrado para origem: ${this.origin}`);
    }

    if (!(this.scanner as any).isAvailable(this.settings)) {
      throw new Error(
        `Scanner ${this.scanner.label} não está disponível ou não configurado.`,
      );
    }

    const patterns = await this.resolvePatterns();

    if (patterns.length === 0 && this.type !== "dast") {
      throw new Error("Nenhum pattern ativo encontrado para execução.");
    }

    const scanDate = new Date();
    const scanObjectId = new mongoose.Types.ObjectId();
    const scan = new Scan({
      _id: scanObjectId,
      scanId: buildScanId(scanObjectId, scanDate),
      tenantId: this.tenantObjectId,
      type: this.type,
      origin: this.origin,
      scanDate,
      status: "running",
      totalOccurrences: 0,
      patternCount: patterns.length,
      failedPatterns: 0,
      riskScore: 0,
      riskBand: "minimal",
      progress: {
        completed: 0,
        total: patterns.length,
        stage: "scanning",
        message: "Executando scanner...",
      },
    });
    await scan.save();

    const scanIdStr = scan._id.toString();
    const scanNumber =
      scan.scanId ??
      `SCAN-${scanDate.toISOString().slice(0, 10).replace(/-/g, "")}-${scan._id.toString().slice(-6).toUpperCase()}`;

    const startTime = Date.now();

    try {
      const context: ScannerContext = {
        tenantId: this.tenantId,
        settings: this.settings as any,
        patterns,
        scanId: scanIdStr,
      };

      const execution: ScannerExecutionResult = await this.scanner.execute(
        context,
      );

      const {
        newObservations,
        updatedObservations,
        resolvedObservations,
        reopenedObservations,
        duplicatesMerged,
      } = await this.processResults(scan, execution);

      const { aggregateRisk } = await import("@/lib/risk");
      const riskFindings: RiskFinding[] = [];
      for (const patternResult of execution.patterns) {
        for (const finding of patternResult.findings) {
          riskFindings.push({
            severity: (finding.severity ?? patternResult.severity) as RiskFinding["severity"],
            status: "open",
            hitCount: finding.hitCount,
          });
        }
      }
      const risk = aggregateRisk(riskFindings);

      await SASTScanResult.create({
        scanId: scan._id,
        tenantId: this.tenantObjectId,
        patterns: execution.patterns.map((p) => ({
          patternId: new mongoose.Types.ObjectId(p.patternId),
          query: p.query || p.patternName || p.category || "ai-sast",
          category: p.category,
          severity: p.severity,
          slaHours: p.slaHours,
          results: p.findings,
          hitCount: p.findings.length,
          error: p.error || undefined,
        })),
        totalOccurrences: execution.totalOccurrences,
        failedPatterns: execution.failedPatterns,
      });

      const completedAt = new Date();
      await Scan.findByIdAndUpdate(scan._id, {
        $set: {
          status: "completed",
          totalOccurrences: execution.totalOccurrences,
          patternCount: execution.patternCount,
          failedPatterns: execution.failedPatterns,
          completedAt,
          durationMs: completedAt.getTime() - scanDate.getTime(),
          riskScore: risk.score,
          riskBand: risk.band,
          summary: execution.summary,
        },
      });

      return {
        scanId: scanIdStr,
        scanNumber,
        status: "completed",
        totalOccurrences: execution.totalOccurrences,
        patternCount: execution.patternCount,
        failedPatterns: execution.failedPatterns,
        risk: { score: risk.score, band: risk.band },
        newObservations,
        updatedObservations,
        resolvedObservations,
        reopenedObservations,
        duplicatesMerged,
        executionTimeMs: completedAt.getTime() - startTime,
      };
    } catch (err: any) {
      await Scan.findByIdAndUpdate(scan._id, {
        $set: {
          status: "failed",
          failedPatterns: 1,
          errorMessage: err.message,
          completedAt: new Date(),
        },
      });
      throw err;
    }
  }
  private async resolvePatterns() {
    const { patternIds, rerunOfScanId, mode, profileId } = this as any;

    let patternFilter: Record<string, unknown> = {
      enabled: true,
      deprecated: { $ne: true },
      origin: this.origin,
    };

    if (patternIds && patternIds.length > 0) {
      patternFilter = {
        _id: {
          $in: patternIds.map((id: string) => toObjectId(id)).filter(Boolean),
        },
        enabled: true,
        deprecated: { $ne: true },
      };
    } else if (rerunOfScanId) {
      const priorResult = await SASTScanResult.findOne({
        scanId: toObjectId(rerunOfScanId!),
        tenantId: this.tenantObjectId,
      }).lean();

      if (!priorResult) {
        throw new Error("Resultado do scan anterior não encontrado.");
      }

      const ids = (priorResult.patterns as any[])
        .filter((p: any) => (mode === "failed" ? Boolean(p.error) : true))
        .map((p: any) => p.patternId);

      patternFilter = {
        _id: { $in: ids },
        enabled: true,
        deprecated: { $ne: true },
      };
    } else if (profileId) {
      const { ScanProfile } = await import("@/models/ScanProfile");
      const profile = await ScanProfile.findOne({ _id: toObjectId(profileId!) }).lean();
      if (!profile) throw new Error("Perfil de scan não encontrado.");
      patternFilter = {
        _id: { $in: profile.patternIds },
        enabled: true,
        deprecated: { $ne: true },
      };
    }

    return VulnerabilityPattern.find(patternFilter).lean();
  }


  private async processResults(
    scan: any,
    execution: ScannerExecutionResult,
  ): Promise<{
    newObservations: number;
    updatedObservations: number;
    resolvedObservations: number;
    reopenedObservations: number;
    duplicatesMerged: number;
  }> {
    const now = new Date();
    const tenantId = this.tenantObjectId;

    const activePatternIds = execution.patterns.map((p) => p.patternId);
    const existingObservations = await Observation.find({
      tenantId,
      patternId: {
        $in: activePatternIds.map((id) => toObjectId(id)).filter(Boolean),
      },
    }).lean();

    const observationMap = new Map<string, any>();
    const duplicateIds: string[] = [];

    for (const obs of existingObservations) {
      if (!obs.patternId) continue;
      const key = observationKey(
        obs.patternId.toString(),
        obs.project || "",
        obs.repository || "",
        obs.filePath || "",
      );
      const current = observationMap.get(key);
      if (!current) {
        observationMap.set(key, obs);
        continue;
      }
      if (pickSurvivor(current, obs)) {
        duplicateIds.push(String(obs._id));
      } else {
        duplicateIds.push(String(current._id));
        observationMap.set(key, obs);
      }
    }

    const foundKeys = new Set<string>();
    const newObservations: any[] = [];
    const updates: any[] = [];
    const resolvedUpdates: any[] = [];

    for (const outcome of execution.patterns) {
      if (outcome.error || !outcome.findings) {
        continue;
      }

      for (const item of outcome.findings) {
        const key = observationKey(
          outcome.patternId,
          item.project || "",
          item.repository || "",
          item.filePath || "",
        );
        if (foundKeys.has(key)) continue;
        foundKeys.add(key);

        const existingIssue = observationMap.get(key);
        if (existingIssue) {
          const wasResolved = existingIssue.status === "resolved";

          const setFields: Record<string, unknown> = {
            lastSeen: now,
            hitCount: item.hitCount || 0,
            patternId: outcome.patternId,
            hits: item.hits || [],
            scanId: scan._id,
            project: item.project || "",
            repository: item.repository || "",
          };

          const updateOp: Record<string, unknown> = { $set: setFields };

          if (wasResolved) {
            setFields.status = "open";
            setFields.reopenedAt = now;
            updateOp.$inc = { recurrenceCount: 1 };
          }

          updates.push({
            updateOne: {
              filter: { _id: existingIssue._id },
              update: updateOp,
            },
          });
        } else {
          const slaDueAt = new Date(
            now.getTime() + (outcome.slaHours || 72) * 3600 * 1000,
          );

          newObservations.push({
            tenantId,
            scanId: scan._id,
            patternId: outcome.patternId,
            query: outcome.query || "",
            category: outcome.category,
            severity: outcome.severity,
            slaHours: outcome.slaHours,
            fileName: item.fileName,
            filePath: item.filePath,
            project: item.project || "",
            repository: item.repository || "",
            branch: item.branch || "main",
            hitCount: item.hitCount || 0,
            hits: item.hits || [],
            status: "open",
            firstSeen: now,
            lastSeen: now,
            slaDueAt,
            snippet: item.snippet || null,
            lineNumber: item.lineNumber || 0,
          });
        }
      }
    }

    // Auto-resolve observations not found in this scan
    observationMap.forEach((issue: any, key: string) => {
      if (foundKeys.has(key)) return;
      if (issue.status === "resolved") return;
      if (issue.status === "wont_fix") return;
      if (issue.status === "expired") return;

      const resolvedReason =
        (issue.recurrenceCount ?? 0) > 0 ? "auto-resolved" : "scan-not-found";

      resolvedUpdates.push({
        updateOne: {
          filter: { _id: issue._id },
          update: {
            $set: {
              status: "resolved",
              resolvedAt: now,
              resolvedReason,
            },
          },
        },
      });
    });

    // Merge duplicates
    for (const dupId of duplicateIds) {
      resolvedUpdates.push({
        updateOne: {
          filter: { _id: dupId },
          update: {
            $set: {
              status: "resolved",
              resolvedAt: now,
              resolvedReason: "duplicate-merged",
            },
          },
        },
      });
    }

    const insertedDetected =
      newObservations.length > 0
        ? await insertManyBatched(Observation, newObservations)
        : [];
    if (updates.length > 0) await bulkWriteBatched(Observation, updates);
    if (resolvedUpdates.length > 0)
      await bulkWriteBatched(Observation, resolvedUpdates);

    return {
      newObservations: insertedDetected.length,
      updatedObservations: updates.length,
      resolvedObservations: resolvedUpdates.length - duplicateIds.length,
      reopenedObservations: 0,
      duplicatesMerged: duplicateIds.length,
    };
  }
}
