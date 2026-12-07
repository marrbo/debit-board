import { type NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { Repository } from "@/models/Repository";
import { Project } from "@/models/Project";
import { SavedQuery } from "@/models/SavedQuery";
import { handleGenericGet } from "@/lib/api-handler";
import type { PipelineStage } from "mongoose";
import { Team } from "@/models/Team";
import mongoose from "mongoose";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";

/**
 * Lista recursos do endpoint /api/repositories.
 *
 * Este endpoint expõe a operação get em /api/repositories.
 *
 * @summary Lista recursos do endpoint /api/repositories
 * @tags Repositories
 * @route GET /api/repositories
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

  // 1. Identificação da Query (ID Salvo ou String na URL)
  const dbqlId = searchParams.get("q"); // ou 'dbqlId' dependendo da sua convenção
  const searchQueryRaw = searchParams.get("search") || "";
  const isAll = searchParams.get("all") === "true";

  const additionalMatch: Record<string, unknown> = {};
  const projectId = searchParams.get("projectId");

  const teamId = searchParams.get("teamId");
  if (teamId && teamId !== "all" && mongoose.Types.ObjectId.isValid(teamId)) {
    const teamObjectId = new mongoose.Types.ObjectId(teamId);
    const team = await Team.findOne({
      _id: teamObjectId,
      ...(tenantId ? { tenantId } : {}),
    }).lean();
    if (team && !team.isGlobal) {
      const teamProjects = await Project.find({
        ...(tenantId ? { tenantId } : {}),
        $or: [
          { teamId: teamObjectId },
          ...(team.projectIds?.length
            ? [{ _id: { $in: team.projectIds } }]
            : []),
        ],
      })
        .select("_id")
        .lean();
      additionalMatch.projectId = {
        $in: teamProjects.map((p) => p._id.toString()),
      };
    }
  }

  let finalSearchQuery = searchQueryRaw;

  if (dbqlId) {
    try {
      const savedQuery = await SavedQuery.findById(dbqlId).lean();
      if (savedQuery?.queryString) {
        finalSearchQuery = savedQuery.queryString;
      }
    } catch (error) {
      console.error("Erro ao buscar SavedQuery:", error);
    }
  }

  // 2. Filtros de Match Básico (ex: projectId)
  if (projectId && projectId !== "all") {
    additionalMatch.projectId = projectId;
  }

  // 3. Tratamento Especial para Projeto (Join)
  // Como o handleGenericGet aplica o $match no início, e o campo 'project' no
  // modelo Repository é apenas o ID, precisamos extrair a busca por "nome"
  // para aplicá-la DEPOIS do $lookup.
  let projectNameFilter: string | null = null;
  const projectMatch = finalSearchQuery.match(/\bproject:\s*([^\s]+)/);
  if (projectMatch) {
    projectNameFilter = projectMatch[1];
  }

  // 4. Construção do Pipeline Customizado
  const customPipeline: PipelineStage[] = [
    {
      $addFields: {
        projectObjectId: {
          $convert: {
            input: "$projectId",
            to: "objectId",
            onError: null,
            onNull: null,
          },
        },
      },
    },
    {
      $lookup: {
        from: "projects",
        localField: "projectObjectId",
        foreignField: "_id",
        as: "projectInfo",
      },
    },
    { $unwind: { path: "$projectInfo", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: "teams",
        localField: "projectInfo.teamId",
        foreignField: "_id",
        as: "teamInfo",
      },
    },
    { $unwind: { path: "$teamInfo", preserveNullAndEmptyArrays: true } },
    // 🔥 Cria o campo "project" para que o $sort consiga usar "project.name"
    {
      $addFields: {
        scanTargetBaseUrl: { $ifNull: ["$scanTargetBaseUrl", "$dastUrl"] },
        project: {
          _id: "$projectInfo._id",
          name: "$projectInfo.name",
          teamId: "$projectInfo.teamId",
        },
        team: {
          _id: "$teamInfo._id",
          name: "$teamInfo.name",
        },
      },
    },
  ];

  // Se houver busca por nome de projeto, injetamos o match após o lookup
  if (projectNameFilter) {
    const escaped = projectNameFilter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regexPattern = projectNameFilter.includes("*")
      ? escaped.replace(/\*/g, ".*")
      : "^" + escaped + "$";

    customPipeline.push({
      $match: {
        "projectInfo.name": { $regex: regexPattern, $options: "i" },
        "project.name": { $regex: regexPattern, $options: "i" },
      },
    });
  }

  // 5. Execução via Handler Genérico
  return handleGenericGet(req, {
    model: Repository,
    defaultSort: "createdAt",
    additionalMatch,
    overrideSearchQuery: finalSearchQuery,
    customPipeline,
    all: isAll,
    projection: {
      _id: 1,
      name: 1,
      projectId: 1,
      url: 1,
      scanTargetBaseUrl: 1,
      dastIgnoreSsl: 1,
      isActive: 1,
      createdAt: 1,
      tenantId: 1,
      project: {
        _id: "$projectInfo._id",
        name: "$projectInfo.name",
        teamId: "$projectInfo.teamId",
      },
      team: {
        _id: "$teamInfo._id",
        name: "$teamInfo.name",
      },
    },
  });
}
