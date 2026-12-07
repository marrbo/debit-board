// app/api/projects/route.ts
import { type NextRequest } from "next/server";
import mongoose, { type PipelineStage } from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";
import { Project } from "@/models/Project";
import { Team } from "@/models/Team";
import { SavedQuery } from "@/models/SavedQuery";
import { handleGenericGet } from "@/lib/api-handler";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";

/**
 * Lista recursos do endpoint /api/projects.
 *
 * Este endpoint expõe a operação get em /api/projects.
 *
 * @summary Lista recursos do endpoint /api/projects
 * @tags Projects
 * @route GET /api/projects
 * @async
 * @function GET
 * @param {NextRequest} req - Requisição HTTP recebida pelo endpoint.
 * @returns {Promise<NextResponse>} Resposta JSON da operação executada.
 */
export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;
  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));

  await connectToDatabase();
  const { searchParams } = new URL(req.url);
  const dbqlId = searchParams.get("q");
  const searchQueryRaw = searchParams.get("search") || "";
  const isAll = searchParams.get("all") === "true"; // 🔹 Retorna todos, sem paginação
  const available = searchParams.get("available") === "true"; // 🔹 Somente disponíveis (sem time)
  const teamId = searchParams.get("teamId");

  let finalSearchQuery = searchQueryRaw;
  if (dbqlId) {
    try {
      const savedQuery = await SavedQuery.findById(dbqlId).lean();
      if (savedQuery?.queryString) finalSearchQuery = savedQuery.queryString;
    } catch (error) {
      console.error("Erro ao buscar SavedQuery:", error);
    }
  }

  // 🔹 Filtro adicional: apenas projetos disponíveis (sem time) ou por time específico
  const additionalMatch: Record<string, unknown> = {};
  if (available) {
    additionalMatch.teamId = { $in: [null, undefined] };
  } else if (
    teamId &&
    teamId !== "all" &&
    mongoose.Types.ObjectId.isValid(teamId)
  ) {
    const teamObjId = new mongoose.Types.ObjectId(teamId);
    const team = await Team.findOne({
      _id: teamObjId,
      ...(tenantId ? { tenantId } : {}),
    })
      .select("isGlobal projectIds")
      .lean();
    if (team && !team.isGlobal) {
      additionalMatch.$or = [
        { teamId: teamObjId },
        ...(team.projectIds?.length ? [{ _id: { $in: team.projectIds } }] : []),
      ];
    }
  }

  const projectCustomPipeline: PipelineStage[] = [
    {
      $lookup: {
        from: "repositories",
        let: { pid: { $toString: "$_id" } },
        pipeline: [
          { $match: { $expr: { $eq: ["$projectId", "$$pid"] } } },
          { $count: "count" },
        ],
        as: "repoCount",
      },
    },
    {
      $addFields: {
        repositoryCount: {
          $ifNull: [{ $arrayElemAt: ["$repoCount.count", 0] }, 0],
        },
      },
    },
  ];

  return handleGenericGet(req, {
    model: Project,
    defaultSort: "createdAt",
    additionalMatch,
    overrideSearchQuery: finalSearchQuery,
    all: isAll,
    projection: {
      _id: 1,
      name: 1,
      azureProjectId: 1,
      url: 1,
      description: 1,
      defaultTeamImageUrl: 1,
      repositoryCount: 1,
      syncDate: 1,
      createdAt: 1,
      tenantId: 1,
      teamId: 1,
      isActive: 1,
    },
    customPipeline: projectCustomPipeline,
  });
}
