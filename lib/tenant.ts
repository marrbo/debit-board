import mongoose from "mongoose";
import { Tenant } from "@/models/Tenant";
import { User } from "@/models/User";
import { Team } from "@/models/Team";
import { Project } from "@/models/Project";
import { Repository } from "@/models/Repository";
import { toObjectId } from "./mongo-id";
import { normalizeProjectIds } from "./serverUtils";

export interface TenantFallbackInput {
  tenantId?: string | null;
  organization?: string | null;
  organizationCandidates?: string[];
  sub?: string | null;
  email?: string | null;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Resolve o Tenant efetivo com prioridade para a Organization do Keycloak:
 * 1. `organizationCandidates` / `organization` por `_id`, `uuid`, `dominio` ou `name`
 * 2. `tenantId` explícito (ObjectId válido)
 * 3. `User` cadastrado (`sub` ou `email`)
 * 4. Primeiro `Tenant` ativo do ambiente (fallback retroativo single->multi)
 */
export async function resolveTenantFallback(input: TenantFallbackInput) {
  const rawCandidates = [
    ...(input.organizationCandidates ?? []),
    ...(input.organization ? [input.organization] : []),
  ]
    .map((c) => c.trim())
    .filter(Boolean);

  const candidates = Array.from(new Set(rawCandidates));

  for (const org of candidates) {
    if (mongoose.Types.ObjectId.isValid(org)) {
      const byOrgId = await Tenant.findById(org).lean();
      if (byOrgId) return byOrgId;
    }
    const bySlug = await Tenant.findOne({
      $or: [{ uuid: org }, { dominio: org }, { name: org }],
    }).lean();
    if (bySlug) return bySlug;

    const ciRegex = new RegExp(`^${escapeRegex(org)}$`, "i");
    const byCi = await Tenant.findOne({
      $or: [{ dominio: ciRegex }, { name: ciRegex }],
    }).lean();
    if (byCi) return byCi;
  }

  if (candidates.length > 0) {
    console.warn(
      "[Auth][Tenant] Organization do Keycloak não encontrada no banco:",
      { candidates },
    );
  }

  if (input.tenantId && mongoose.Types.ObjectId.isValid(input.tenantId)) {
    const byId = await Tenant.findById(input.tenantId).lean();
    if (byId) return byId;
  }

  if (input.sub || input.email) {
    const userQuery = input.sub ? { sub: input.sub } : { email: input.email };
    const dbUser = await User.findOne(userQuery).select("tenantId").lean();
    if (dbUser?.tenantId) {
      const byUserTenant = await Tenant.findById(dbUser.tenantId).lean();
      if (byUserTenant) return byUserTenant;
    }
  }

  if (candidates.length === 0) {
    console.warn(
      "[Auth][Tenant] Organization ausente no token Keycloak; aplicando fallback para tenant ativo.",
    );
  }

  return await Tenant.findOne({ isActive: true }).sort({ createdAt: 1 }).lean();
}

export async function ensureGlobalTeam(
  tenantId: mongoose.Types.ObjectId | string | null | undefined,
): Promise<void> {
  const tenantObjId = toObjectId(tenantId);
  if (!tenantObjId) return;

  await Team.findOneAndUpdate(
    { tenantId: tenantObjId, isGlobal: true },
    {
      $setOnInsert: {
        tenantId: tenantObjId,
        name: "Global",
        members: [],
        isGlobal: true,
        projectIds: [],
      },
    },
    { upsert: true, new: true },
  );
}

/**
 * Resolve `tenantId` efetivo em rotas/APIs, permitindo override via header
 * `x-tenant-id` apenas quando o usuário é admin ativo.
 */
export function resolveEffectiveTenantId(
  sessionTenantId: string | undefined | null,
  options?: { requestedTenantId?: string | null; isAdmin?: boolean },
): mongoose.Types.ObjectId | null {
  if (
    options?.isAdmin &&
    options.requestedTenantId &&
    mongoose.Types.ObjectId.isValid(options.requestedTenantId)
  ) {
    return new mongoose.Types.ObjectId(options.requestedTenantId);
  }
  return toObjectId(sessionTenantId);
}

export interface HierarchyScopeInput {
  tenantId: mongoose.Types.ObjectId;
  teamId?: string | null;
  projectId?: string | null;
  repositoryId?: string | null;
}

export interface HierarchyScopeResult {
  /** Nomes de projetos permitidos (`null` = sem restrição por projeto). */
  projectNames: string[] | null;
  /** Nomes de repositórios permitidos (`null` = sem restrição por repo). */
  repositoryNames: string[] | null;
}

/**
 * Resolve a hierarquia `Tenant > Team > Project > Repository` com isolamento
 * estrito por `tenantId` em todas as camadas.
 */
export async function resolveHierarchyScope(
  input: HierarchyScopeInput,
): Promise<HierarchyScopeResult> {
  const { tenantId, teamId, projectId, repositoryId } = input;
  let projectNames: string[] | null = null;
  let repositoryNames: string[] | null = null;

  if (teamId && teamId !== "all") {
    const teamObjId = toObjectId(teamId);
    if (!teamObjId) return { projectNames: [], repositoryNames: [] };

    const team = await Team.findOne({ _id: teamObjId, tenantId })
      .select("isGlobal projectIds")
      .lean();
    if (!team) return { projectNames: [], repositoryNames: [] };

    if (!team.isGlobal) {
      const pIds = normalizeProjectIds(team.projectIds);
      if (pIds.length === 0) return { projectNames: [], repositoryNames: [] };

      const projects = await Project.find({ _id: { $in: pIds }, tenantId })
        .select("name")
        .lean();
      projectNames = projects.map((p) => p.name);
    }
  }

  if (projectId && projectId !== "all") {
    const projectObjId = toObjectId(projectId);
    const project = projectObjId
      ? await Project.findOne({ _id: projectObjId, tenantId })
          .select("name")
          .lean()
      : await Project.findOne({ name: projectId, tenantId })
          .select("name")
          .lean();

    if (!project) return { projectNames: [], repositoryNames: [] };
    if (projectNames !== null && !projectNames.includes(project.name)) {
      return { projectNames: [], repositoryNames: [] };
    }
    projectNames = [project.name];
  }

  if (repositoryId && repositoryId !== "all") {
    const repoObjId = toObjectId(repositoryId);
    const repo = repoObjId
      ? await Repository.findOne({ _id: repoObjId, tenantId })
          .select("name projectId")
          .lean()
      : await Repository.findOne({ name: repositoryId, tenantId })
          .select("name projectId")
          .lean();

    if (!repo) return { projectNames: [], repositoryNames: [] };
    repositoryNames = [repo.name];

    if (repo.projectId && mongoose.Types.ObjectId.isValid(String(repo.projectId))) {
      const repoProj = await Project.findOne({ _id: repo.projectId, tenantId })
        .select("name")
        .lean();
      if (repoProj) {
        if (projectNames !== null && !projectNames.includes(repoProj.name)) {
          return { projectNames: [], repositoryNames: [] };
        }
        projectNames = [repoProj.name];
      }
    }
  }

  return { projectNames, repositoryNames };
}
