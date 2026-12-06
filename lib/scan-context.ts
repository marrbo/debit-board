// lib/scan-context.ts
import type mongoose from "mongoose";
import { Team } from "@/models/Team";
import { Project } from "@/models/Project";
import { Repository } from "@/models/Repository";
import { toObjectId } from "@/lib/mongo-id";

export function validateHttpUrl(raw: unknown): {
  ok: true;
  url: string;
} | {
  ok: false;
  error: string;
} {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) {
    return { ok: false, error: "URL é obrigatória." };
  }
  try {
    const parsed = new URL(trimmed);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return { ok: false, error: "URL deve usar protocolo HTTP ou HTTPS." };
    }
    return { ok: true, url: trimmed };
  } catch {
    return { ok: false, error: "URL inválida." };
  }
}

export interface ResolvedScanScope {
  teamId: mongoose.Types.ObjectId | null;
  teamName: string | null;
  projectId: mongoose.Types.ObjectId | null;
  projectName: string | null;
  repositoryId: mongoose.Types.ObjectId | null;
  repositoryName: string | null;
  teamProjectNames: string[] | null;
  repository: {
    _id: mongoose.Types.ObjectId;
    name: string;
    projectId: string;
    scanTargetBaseUrl?: string | null;
    dastIgnoreSsl?: boolean;
  } | null;
}

/**
 * Popula `targetUrl` em tempo de resposta a partir de `Repository.scanTargetBaseUrl`
 * para evitar duplicação e inconsistência de URL entre `Scan` e `Repository`.
 */
export async function attachScanTargets<
  T extends { repositoryId?: unknown; targetUrl?: string | null; type?: string },
>(tenantId: mongoose.Types.ObjectId | string, scans: T[]): Promise<T[]> {
  if (!scans || scans.length === 0) return scans;
  const tenantObjId = toObjectId(String(tenantId));
  if (!tenantObjId) return scans;

  const repoIds = Array.from(
    new Set(
      scans
        .map((s) => (s.repositoryId ? toObjectId(String(s.repositoryId)) : null))
        .filter((id): id is mongoose.Types.ObjectId => Boolean(id)),
    ),
  );
  if (repoIds.length === 0) return scans;

  const repos = await Repository.collection
    .find(
      { _id: { $in: repoIds }, tenantId: tenantObjId },
      { projection: { _id: 1, scanTargetBaseUrl: 1, dastUrl: 1 } },
    )
    .toArray();

  const urlMap = new Map(
    repos.map((r) => [
      String(r._id),
      (typeof r.scanTargetBaseUrl === "string" && r.scanTargetBaseUrl) ||
        (typeof r.dastUrl === "string" && r.dastUrl) ||
        null,
    ]),
  );

  for (const s of scans) {
    if (!s.repositoryId) continue;
    const repoUrl = urlMap.get(String(s.repositoryId));
    if (repoUrl) {
      s.targetUrl = repoUrl;
    }
  }
  return scans;
}

export async function resolveScanScope(params: {
  tenantId: mongoose.Types.ObjectId;
  teamId?: unknown;
  projectId?: unknown;
  repositoryId?: unknown;
}): Promise<ResolvedScanScope> {
  const { tenantId } = params;
  const repoObjId =
    typeof params.repositoryId === "string" && params.repositoryId.trim()
      ? toObjectId(params.repositoryId)
      : null;
  const projectObjId =
    typeof params.projectId === "string" && params.projectId.trim()
      ? toObjectId(params.projectId)
      : null;
  const teamObjId =
    typeof params.teamId === "string" && params.teamId.trim()
      ? toObjectId(params.teamId)
      : null;

  let resolvedRepo: ResolvedScanScope["repository"] = null;
  let resolvedProject: {
    _id: mongoose.Types.ObjectId;
    name: string;
    teamId?: mongoose.Types.ObjectId | null;
  } | null = null;
  let resolvedTeam: {
    _id: mongoose.Types.ObjectId;
    name: string;
    isGlobal?: boolean;
    projectIds?: mongoose.Types.ObjectId[];
  } | null = null;

  if (repoObjId) {
    const repo = await Repository.collection.findOne(
      { _id: repoObjId, tenantId },
      {
        projection: {
          _id: 1,
          name: 1,
          projectId: 1,
          scanTargetBaseUrl: 1,
          dastUrl: 1,
          dastIgnoreSsl: 1,
        },
      },
    );
    if (!repo) {
      throw new Error("Repositório não encontrado para este tenant.");
    }
    const baseUrl =
      (typeof repo.scanTargetBaseUrl === "string" && repo.scanTargetBaseUrl) ||
      (typeof repo.dastUrl === "string" && repo.dastUrl) ||
      null;
    resolvedRepo = {
      _id: repo._id as mongoose.Types.ObjectId,
      name: String(repo.name),
      projectId: String(repo.projectId),
      scanTargetBaseUrl: baseUrl,
      dastIgnoreSsl: Boolean(repo.dastIgnoreSsl),
    };

    const repoProjObjId = toObjectId(String(repo.projectId ?? ""));
    if (repoProjObjId) {
      const proj = await Project.findOne({ _id: repoProjObjId, tenantId })
        .select("_id name teamId")
        .lean();
      if (proj) {
        resolvedProject = {
          _id: proj._id as mongoose.Types.ObjectId,
          name: proj.name,
          teamId: (proj.teamId as mongoose.Types.ObjectId | null) ?? null,
        };
      }
    }
  } else if (projectObjId) {
    const proj = await Project.findOne({ _id: projectObjId, tenantId })
      .select("_id name teamId")
      .lean();
    if (!proj) {
      throw new Error("Projeto não encontrado para este tenant.");
    }
    resolvedProject = {
      _id: proj._id as mongoose.Types.ObjectId,
      name: proj.name,
      teamId: (proj.teamId as mongoose.Types.ObjectId | null) ?? null,
    };
  }

  // Resolve o time: prioriza o time vinculado ao projeto; se ausente, usa teamId informado
  const effectiveTeamObjId = resolvedProject?.teamId ?? teamObjId;
  if (effectiveTeamObjId) {
    const team = await Team.findOne({ _id: effectiveTeamObjId, tenantId })
      .select("_id name isGlobal projectIds")
      .lean();
    if (team) {
      resolvedTeam = {
        _id: team._id as mongoose.Types.ObjectId,
        name: team.name,
        isGlobal: team.isGlobal,
        projectIds: team.projectIds as mongoose.Types.ObjectId[] | undefined,
      };
    }
  }

  // Se apenas `teamId` (não-global) foi selecionado, resolve nomes dos projetos do time
  let teamProjectNames: string[] | null = null;
  if (!resolvedProject && resolvedTeam && !resolvedTeam.isGlobal) {
    const teamProjects = await Project.find({
      tenantId,
      $or: [
        { teamId: resolvedTeam._id },
        ...(resolvedTeam.projectIds?.length
          ? [{ _id: { $in: resolvedTeam.projectIds } }]
          : []),
      ],
    })
      .select("name")
      .lean();
    teamProjectNames = teamProjects.map((p) => p.name);
  }

  return {
    teamId: resolvedTeam?._id ?? null,
    teamName: resolvedTeam?.name ?? null,
    projectId: resolvedProject?._id ?? null,
    projectName: resolvedProject?.name ?? null,
    repositoryId: resolvedRepo?._id ?? null,
    repositoryName: resolvedRepo?.name ?? null,
    teamProjectNames,
    repository: resolvedRepo,
  };
}
