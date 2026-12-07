// lib/observation-enrichment.ts
import type mongoose from "mongoose";
import { Scan } from "@/models/Scan";
import { Repository } from "@/models/Repository";
import { Tenant } from "@/models/Tenant";
import { toObjectId } from "@/lib/mongo-id";
import { buildAzureRepoWebUrl } from "@/lib/azure-url";

function buildRepoWebUrl(
  repoDoc: { url?: unknown } | undefined,
  azureSettings:
    | { deploymentType?: string; instanceUrl?: string; azureCollection?: string }
    | undefined,
  project?: string,
  repository?: string,
): string | null {
  const rawUrl = typeof repoDoc?.url === "string" ? repoDoc.url : "";
  if (rawUrl && !rawUrl.includes("/_apis/")) {
    return rawUrl;
  }
  if (azureSettings?.instanceUrl && project && repository) {
    return buildAzureRepoWebUrl(azureSettings, project, repository) || null;
  }
  return rawUrl || null;
}

export async function enrichObservationsMetadata(params: {
  tenantId: mongoose.Types.ObjectId | string;
  observations: Array<Record<string, any>>;
}): Promise<void> {
  const { observations } = params;
  if (!observations || observations.length === 0) return;

  const tenantObjId = toObjectId(String(params.tenantId));
  if (!tenantObjId) return;

  const scanIds = Array.from(
    new Set(
      observations
        .map((o) => (o.scanId ? String(o.scanId) : null))
        .filter((id): id is string => Boolean(id)),
    ),
  )
    .map((id) => toObjectId(id))
    .filter((id): id is mongoose.Types.ObjectId => Boolean(id));

  const scans =
    scanIds.length > 0
      ? await Scan.find({ _id: { $in: scanIds }, tenantId: tenantObjId })
          .select("_id origin type targetUrl repositoryId")
          .lean()
      : [];

  const scanMap = new Map(scans.map((s) => [String(s._id), s]));

  const repoIds = scans
    .map((s) => (s.repositoryId ? toObjectId(String(s.repositoryId)) : null))
    .filter((id): id is mongoose.Types.ObjectId => Boolean(id));
  const repoNames = Array.from(
    new Set(
      observations
        .map((o) => (typeof o.repository === "string" ? o.repository : null))
        .filter((r): r is string => Boolean(r)),
    ),
  );

  const repoOr: Array<Record<string, unknown>> = [];
  if (repoIds.length > 0) repoOr.push({ _id: { $in: repoIds } });
  if (repoNames.length > 0) repoOr.push({ name: { $in: repoNames } });

  const [repos, tenant] = await Promise.all([
    repoOr.length > 0
      ? Repository.collection
          .find(
            { tenantId: tenantObjId, $or: repoOr },
            {
              projection: {
                _id: 1,
                name: 1,
                url: 1,
                scanTargetBaseUrl: 1,
                dastUrl: 1,
              },
            },
          )
          .toArray()
      : Promise.resolve([]),
    Tenant.findById(tenantObjId).select("azureSettings").lean(),
  ]);

  const repoById = new Map(repos.map((r) => [String(r._id), r]));
  const repoByName = new Map(repos.map((r) => [String(r.name), r]));

  for (const obs of observations) {
    const scan = obs.scanId ? scanMap.get(String(obs.scanId)) : undefined;
    const patternOrigin = obs.pattern?.origin ?? obs.patternId?.origin ?? null;

    const inferredIsDast =
      scan?.type === "dast" ||
      scan?.origin === "zap" ||
      patternOrigin === "zap" ||
      obs.category === "DAST" ||
      obs.branch === "live";

    obs.scanOrigin =
      scan?.origin ??
      patternOrigin ??
      (inferredIsDast ? "zap" : "azure-search-code");
    obs.scanType = scan?.type ?? (inferredIsDast ? "dast" : "sast");

    const repoDoc =
      (scan?.repositoryId ? repoById.get(String(scan.repositoryId)) : undefined) ??
      (obs.repository ? repoByName.get(String(obs.repository)) : undefined);

    obs.targetUrl =
      (typeof repoDoc?.scanTargetBaseUrl === "string" &&
        repoDoc.scanTargetBaseUrl) ||
      (typeof repoDoc?.dastUrl === "string" && repoDoc.dastUrl) ||
      scan?.targetUrl ||
      null;

    obs.repositoryUrl = buildRepoWebUrl(
      repoDoc,
      tenant?.azureSettings as any,
      obs.project,
      obs.repository,
    );
  }
}
