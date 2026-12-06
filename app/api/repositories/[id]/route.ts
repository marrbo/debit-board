// app/api/repositories/[id]/route.ts
import { type NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { Repository } from "@/models/Repository";
import { Project } from "@/models/Project";
import { Team } from "@/models/Team";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";
import { validateHttpUrl } from "@/lib/scan-context";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, context: RouteContext) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = toObjectId(auth.user.tenantId);
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  const { id } = await context.params;
  const repoObjId = toObjectId(id);
  if (!repoObjId) {
    return NextResponse.json(
      { error: "ID de repositório inválido." },
      { status: 400 },
    );
  }

  await connectToDatabase();

  const repo = await Repository.collection.findOne({ _id: repoObjId, tenantId });
  if (!repo) {
    return NextResponse.json(
      { error: "Repositório não encontrado." },
      { status: 404 },
    );
  }

  const projObjId = toObjectId(String(repo.projectId ?? ""));
  const project = projObjId
    ? await Project.findOne({ _id: projObjId, tenantId })
        .select("_id name teamId")
        .lean()
    : null;
  const team = project?.teamId
    ? await Team.findOne({ _id: project.teamId, tenantId })
        .select("_id name")
        .lean()
    : null;

  return NextResponse.json({
    ...repo,
    scanTargetBaseUrl: repo.scanTargetBaseUrl ?? repo.dastUrl ?? null,
    project: project
      ? { _id: project._id, name: project.name, teamId: project.teamId ?? null }
      : null,
    team: team ? { _id: team._id, name: team.name } : null,
  });
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = toObjectId(auth.user.tenantId);
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  const { id } = await context.params;
  const repoObjId = toObjectId(id);
  if (!repoObjId) {
    return NextResponse.json(
      { error: "ID de repositório inválido." },
      { status: 400 },
    );
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const updates: Record<string, unknown> = {};
  const rawTargetUrl =
    body.scanTargetBaseUrl !== undefined ? body.scanTargetBaseUrl : body.dastUrl;

  if (rawTargetUrl !== undefined) {
    if (rawTargetUrl === null || rawTargetUrl === "") {
      updates.scanTargetBaseUrl = null;
    } else {
      const validated = validateHttpUrl(rawTargetUrl);
      if (validated.ok === false) {
        return NextResponse.json({ error: validated.error }, { status: 400 });
      }
      updates.scanTargetBaseUrl = validated.url;
    }
  }

  if (body.dastIgnoreSsl !== undefined) {
    updates.dastIgnoreSsl = Boolean(body.dastIgnoreSsl);
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json(
      { error: "Nenhum campo DAST informado para atualização." },
      { status: 400 },
    );
  }

  await connectToDatabase();

  // Usa collection nativa para garantir persistência mesmo com schema em cache no HMR
  // e remove campo legado `dastUrl`/`dastScanType` para manter apenas `scanTargetBaseUrl`
  const result = await Repository.collection.updateOne(
    { _id: repoObjId, tenantId },
    {
      $set: updates,
      $unset: { dastUrl: "", dastScanType: "" },
    },
  );

  if (result.matchedCount === 0) {
    return NextResponse.json(
      { error: "Repositório não encontrado." },
      { status: 404 },
    );
  }

  const updated = await Repository.collection.findOne({
    _id: repoObjId,
    tenantId,
  });

  return NextResponse.json({ repository: updated });
}
