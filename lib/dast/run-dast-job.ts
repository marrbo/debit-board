// lib/dast/run-dast-job.ts
import { type Db, ObjectId } from "mongodb";
import { bulkWriteBatched, insertManyBatched } from "@/lib/mongodb";
import { decryptSecret } from "@/lib/security/secret-box";
import { ZapClient, type ZapAlert } from "./zap-client";

type RiskSeverity = "low" | "medium" | "high" | "critical";

function zapHtmlToMarkdown(raw?: string): string {
  if (!raw) return "";
  return raw
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\s*\/p\s*>/gi, "\n\n")
    .replace(/<\s*p[^>]*>/gi, "")
    .replace(/<\s*li[^>]*>/gi, "- ")
    .replace(/<\s*\/li\s*>/gi, "\n")
    .replace(/<\s*\/?(ul|ol)[^>]*>/gi, "\n")
    .replace(/<\s*code[^>]*>/gi, "`")
    .replace(/<\s*\/code\s*>/gi, "`")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function mapRisk(risk: string): RiskSeverity {
  switch (risk.toLowerCase()) {
    case "high":
      return "critical";
    case "medium":
      return "high";
    case "low":
      return "medium";
    default:
      return "low";
  }
}

function computeSimpleRisk(alerts: ZapAlert[]): {
  score: number;
  band: "minimal" | "low" | "moderate" | "high" | "critical";
} {
  if (alerts.length === 0) return { score: 0, band: "minimal" };
  const weights: Record<RiskSeverity, number> = {
    critical: 25,
    high: 15,
    medium: 6,
    low: 2,
  };
  let raw = 0;
  for (const a of alerts) {
    raw += weights[mapRisk(a.risk)];
  }
  const score = Math.min(100, raw);
  const band =
    score >= 80
      ? "critical"
      : score >= 60
        ? "high"
        : score >= 30
          ? "moderate"
          : score > 0
            ? "low"
            : "minimal";
  return { score, band };
}

async function processClaimedDastTask(db: Db, task: any): Promise<void> {
  const scansCollection = db.collection("scans");
  const observationsCollection = db.collection("observations");
  const patternsCollection = db.collection("vulnerabilitypatterns");

  const startedAt =
    task.startedAt instanceof Date ? task.startedAt : new Date();

  const updateProgress = async (
    completed: number,
    stage: string,
    message: string,
  ) => {
    await scansCollection
      .updateOne(
        { _id: task._id },
        {
          $set: {
            progress: { completed, total: 100, stage, message },
          },
        },
      )
      .catch(() => {});
  };

  let resolvedProjectName: string | null = task.projectName || null;
  let resolvedRepositoryName: string | null = task.repositoryName || null;
  let effectiveTargetUrl: string =
    typeof task.targetUrl === "string" ? task.targetUrl : "";
  let effectiveIgnoreSsl = Boolean(task.ignoreSsl);

  if (task.repositoryId) {
    try {
      const repoOid =
        typeof task.repositoryId === "string"
          ? new ObjectId(task.repositoryId)
          : task.repositoryId;
      const repoDoc = await db
        .collection("repositories")
        .findOne({ _id: repoOid });
      if (repoDoc) {
        resolvedRepositoryName = resolvedRepositoryName || repoDoc.name || null;
        const repoBaseUrl =
          (typeof repoDoc.scanTargetBaseUrl === "string" &&
            repoDoc.scanTargetBaseUrl) ||
          (typeof repoDoc.dastUrl === "string" && repoDoc.dastUrl) ||
          "";
        if (repoBaseUrl) effectiveTargetUrl = repoBaseUrl;
        if (typeof repoDoc.dastIgnoreSsl === "boolean") {
          effectiveIgnoreSsl = repoDoc.dastIgnoreSsl;
        }
        if (!resolvedProjectName && repoDoc.projectId) {
          const projOid = ObjectId.isValid(String(repoDoc.projectId))
            ? new ObjectId(String(repoDoc.projectId))
            : null;
          const projDoc = projOid
            ? await db.collection("projects").findOne({ _id: projOid })
            : null;
          if (projDoc?.name) resolvedProjectName = projDoc.name;
        }
      }
    } catch {
      // segue fallback
    }
  }

  console.log(
    `[DAST Runner] Processando: ${task.scanId || task._id} (${effectiveTargetUrl || "sem URL"})`,
  );

  try {
    if (!effectiveTargetUrl) {
      throw new Error(
        "Repositório associado não possui `scanTargetBaseUrl` configurada.",
      );
    }

    const zapConnector = task.tenantId
      ? await db
          .collection("connectorconfigs")
          .findOne({ tenantId: task.tenantId, connectorId: "zap" })
          .catch(() => null)
      : null;
    const zapBaseUrl =
      typeof zapConnector?.baseUrl === "string" && zapConnector.baseUrl.trim()
        ? zapConnector.baseUrl.trim()
        : undefined;
    const zapApiKey =
      typeof zapConnector?.apiKeyEncrypted === "string" &&
      zapConnector.apiKeyEncrypted
        ? decryptSecret(zapConnector.apiKeyEncrypted)
        : undefined;

    const zap = new ZapClient(zapBaseUrl, zapApiKey);
    const MAX_ATTEMPTS = 3;
    let alerts: ZapAlert[] = [];
    let lastScanErr: unknown = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        alerts = await zap.runFullScan(
          effectiveTargetUrl,
          effectiveIgnoreSsl,
          async (pct, message) => {
            const prefix =
              attempt > 1 ? `[Tentativa ${attempt}/${MAX_ATTEMPTS}] ` : "";
            await updateProgress(pct, "scanning", `${prefix}${message}`);
          },
        );
        lastScanErr = null;
        break;
      } catch (err: any) {
        lastScanErr = err;
        const msg = String(err?.message || err || "");
        const isTransient =
          /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|Timeout|502|503|504|Falha de rede|EOFException|SSL peer shut down|Remote host terminated|handshake|SSLException|SocketException/i.test(
            msg,
          );
        if (!isTransient || attempt >= MAX_ATTEMPTS) {
          throw err;
        }
        const backoffMs = attempt * 3000;
        console.warn(
          `[DAST Runner] Falha transitória na tentativa ${attempt}/${MAX_ATTEMPTS} (${task.scanId}): ${msg}. Novo retry em ${backoffMs}ms...`,
        );
        await updateProgress(
          5,
          "connecting",
          `Falha transitória com ZAP. Tentativa ${attempt + 1}/${MAX_ATTEMPTS}...`,
        );
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    }
    if (lastScanErr) throw lastScanErr;

    await updateProgress(
      92,
      "processing",
      `Persistindo ${alerts.length} achados...`,
    );

    const parsedTarget = new URL(effectiveTargetUrl);
    const obsProject = resolvedProjectName || parsedTarget.hostname;
    const obsRepository = resolvedRepositoryName || "Repositório não vinculado";
    const eventsCollection = db.collection("observationevents");
    const existingDastObsList = await observationsCollection
      .find({
        tenantId: task.tenantId,
        project: obsProject,
        repository: obsRepository,
        $or: [{ branch: "live" }, { category: "DAST" }],
      })
      .project({
        _id: 1,
        status: 1,
        recurrenceCount: 1,
        patternId: 1,
        query: 1,
        fileName: 1,
        filePath: 1,
      })
      .toArray();
    const matchedObservationIds = new Set<string>();
    const dastEvents: Array<{
      type: "detected" | "reopened" | "resolved";
      observationId: ObjectId;
      patternId: ObjectId;
      patternName: string;
      filePath: string;
      reason?: "regression" | "scan-not-found" | "auto-resolved";
    }> = [];

    for (const alert of alerts) {
      let pattern = null;
      if (alert.cweid) {
        pattern = await patternsCollection.findOne({
          externalIdCWE: `CWE-${alert.cweid}`,
        });
      }
      if (!pattern && alert.name) {
        pattern = await patternsCollection.findOne({ name: alert.name });
      }

      if (!pattern) {
        const count = await patternsCollection.countDocuments({
          origin: "zap",
        });
        const newPattern = {
          _id: new ObjectId(),
          dbId: `ZAP-${(count + 1).toString().padStart(3, "0")}`,
          dbName: alert.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
          name: alert.name,
          category: "DAST",
          severity: mapRisk(alert.risk),
          score:
            alert.risk === "High" ? 9.0 : alert.risk === "Medium" ? 6.0 : 3.0,
          description: zapHtmlToMarkdown(alert.description),
          recommendation: zapHtmlToMarkdown(alert.solution),
          externalIdCWE: alert.cweid ? `CWE-${alert.cweid}` : null,
          externalLink: alert.reference || null,
          origin: "zap",
          enabled: true,
          deprecated: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        await patternsCollection.insertOne(newPattern);
        pattern = newPattern;
      }

      let alertPath = "/";
      try {
        alertPath = new URL(alert.url).pathname || "/";
      } catch {
        alertPath = alert.url || "/";
      }

      const now = new Date();
      const slaHours = (pattern as any).slaHours || 72;
      const snippetParts = [`**URL:** ${alert.url}`];
      if (alert.param) {
        snippetParts.push(`**Parâmetro:** \`${alert.param}\``);
      }
      if (alert.attack) {
        snippetParts.push(
          `**Payload / Ataque:**\n\`\`\`text\n${alert.attack}\n\`\`\``,
        );
      }
      snippetParts.push(
        alert.evidence
          ? `**Evidência (OWASP ZAP):**\n\`\`\`text\n${alert.evidence}\n\`\`\``
          : `**Evidência (OWASP ZAP):**\n_Sem trecho bruto adicional retornado pelo ZAP para este alerta passivo/header._`,
      );
      const snippet = snippetParts.join("\n\n");

      const existingObs = await observationsCollection.findOne({
        tenantId: task.tenantId,
        patternId: pattern._id,
        project: obsProject,
        repository: obsRepository,
        filePath: alertPath,
      });

      if (existingObs) {
        matchedObservationIds.add(String(existingObs._id));
        const setFields: Record<string, unknown> = {
          scanId: task._id,
          lastSeen: now,
          severity: mapRisk(alert.risk),
          slaHours,
          snippet,
        };
        const updateDoc: Record<string, unknown> = { $set: setFields };
        if (existingObs.status === "resolved") {
          setFields.status = "open";
          setFields.reopenedAt = now;
          updateDoc.$inc = { recurrenceCount: 1 };
          dastEvents.push({
            type: "reopened",
            observationId: existingObs._id,
            patternId: pattern._id,
            patternName: alert.name,
            filePath: alertPath,
            reason: "regression",
          });
        }
        await observationsCollection.updateOne(
          { _id: existingObs._id },
          updateDoc,
        );
      } else {
        const obsId = new ObjectId();
        matchedObservationIds.add(String(obsId));
        await observationsCollection.insertOne({
          _id: obsId,
          tenantId: task.tenantId,
          scanId: task._id,
          patternId: pattern._id,
          query: alert.name,
          category: (pattern as any).category || "DAST",
          fileName: alert.name,
          filePath: alertPath,
          project: obsProject,
          repository: obsRepository,
          branch: "live",
          hitCount: 1,
          severity: mapRisk(alert.risk),
          slaHours,
          status: "open",
          firstSeen: now,
          lastSeen: now,
          recurrenceCount: 0,
          slaDueAt: new Date(now.getTime() + slaHours * 60 * 60 * 1000),
          snippet,
          hits: [],
        });
        dastEvents.push({
          type: "detected",
          observationId: obsId,
          patternId: pattern._id,
          patternName: alert.name,
          filePath: alertPath,
        });
      }
    }

    // Marca como `resolved` as observations DAST deste projeto/repositório que NÃO apareceram no novo scan
    const resolveNow = new Date();
    const toResolveOps: any[] = [];
    for (const oldObs of existingDastObsList) {
      if (matchedObservationIds.has(String(oldObs._id))) continue;
      if (
        oldObs.status === "resolved" ||
        oldObs.status === "wont_fix" ||
        oldObs.status === "expired"
      ) {
        continue;
      }
      const resolvedReason: "auto-resolved" | "scan-not-found" =
        (oldObs.recurrenceCount ?? 0) > 0 ? "auto-resolved" : "scan-not-found";
      toResolveOps.push({
        updateOne: {
          filter: { _id: oldObs._id },
          update: {
            $set: {
              status: "resolved",
              resolvedAt: resolveNow,
              resolvedReason,
            },
          },
        },
      });
      if (oldObs.patternId) {
        dastEvents.push({
          type: "resolved",
          observationId: oldObs._id,
          patternId: oldObs.patternId,
          patternName: oldObs.query || oldObs.fileName || "DAST Finding",
          filePath: oldObs.filePath || "/",
          reason: resolvedReason,
        });
      }
    }
    if (toResolveOps.length > 0) {
      await bulkWriteBatched(observationsCollection, toResolveOps);
    }

    if (dastEvents.length > 0) {
      const grouped = new Map<
        string,
        {
          type: "detected" | "reopened" | "resolved";
          patternId: ObjectId;
          patternName: string;
          reason?: "regression" | "scan-not-found" | "auto-resolved";
          observationIds: ObjectId[];
          files: string[];
        }
      >();

      for (const ev of dastEvents) {
        const key = `${ev.type}|${ev.patternId.toString()}|${ev.reason ?? ""}`;
        const entry = grouped.get(key) ?? {
          type: ev.type,
          patternId: ev.patternId,
          patternName: ev.patternName,
          reason: ev.reason,
          observationIds: [],
          files: [],
        };
        entry.observationIds.push(ev.observationId);
        if (ev.filePath && entry.files.length < 5) {
          entry.files.push(ev.filePath);
        }
        grouped.set(key, entry);
      }

      const eventDocs = Array.from(grouped.values()).map((g) => ({
        tenantId: task.tenantId,
        type: g.type,
        at: new Date(),
        actor: {
          type: "scan",
          scanId: task._id,
          displayName: task.scanId || String(task._id),
        },
        observationIds: g.observationIds,
        patternId: g.patternId,
        patternName: g.patternName,
        reason: g.reason,
        metadata: {
          observationCount: g.observationIds.length,
          files: g.files,
        },
      }));

      await insertManyBatched(eventsCollection, eventDocs).catch((evErr) => {
        console.warn("[DAST Runner] Falha ao registrar ObservationEvent:", evErr);
      });
    }

    const risk = computeSimpleRisk(alerts);
    const completedAt = new Date();

    await scansCollection.updateOne(
      { _id: task._id },
      {
        $set: {
          status: "completed",
          completedAt,
          totalOccurrences: alerts.length,
          riskScore: risk.score,
          riskBand: risk.band,
          durationMs: completedAt.getTime() - startedAt.getTime(),
          progress: {
            completed: 100,
            total: 100,
            stage: "completed",
            message: "Concluído",
          },
        },
      },
    );

    console.log(
      `[DAST Runner] Concluído (${task.scanId}): ${alerts.length} achados.`,
    );
  } catch (scanError: any) {
    const errMsg = scanError?.message || String(scanError);
    console.error(`[DAST Runner] Falha (${task.scanId}):`, errMsg);

    const failedAt = new Date();
    await scansCollection.updateOne(
      { _id: task._id },
      {
        $set: {
          status: "failed",
          errorMessage: errMsg,
          completedAt: failedAt,
          durationMs: failedAt.getTime() - startedAt.getTime(),
          progress: {
            completed: 0,
            total: 100,
            stage: "failed",
            message: errMsg,
          },
        },
      },
    );
  }
}

export async function executeDastScanById(
  db: Db,
  scanId: ObjectId | string,
): Promise<boolean> {
  const oid = typeof scanId === "string" ? new ObjectId(scanId) : scanId;
  const task = await db.collection("scans").findOneAndUpdate(
    { _id: oid, type: "dast", status: "pending" },
    {
      $set: {
        status: "running",
        startedAt: new Date(),
        progress: {
          completed: 5,
          total: 100,
          stage: "connecting",
          message: "Conectando ao OWASP ZAP...",
        },
      },
    },
    { returnDocument: "after" },
  );

  if (!task) return false;
  await processClaimedDastTask(db, task);
  return true;
}

export async function claimAndExecuteNextDastScan(db: Db): Promise<boolean> {
  const task = await db.collection("scans").findOneAndUpdate(
    { type: "dast", status: "pending" },
    {
      $set: {
        status: "running",
        startedAt: new Date(),
        progress: {
          completed: 5,
          total: 100,
          stage: "connecting",
          message: "Conectando ao OWASP ZAP...",
        },
      },
    },
    { sort: { createdAt: 1, scanDate: 1 }, returnDocument: "after" },
  );

  if (!task) return false;
  await processClaimedDastTask(db, task);
  return true;
}
