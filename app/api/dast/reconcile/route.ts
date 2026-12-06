// app/api/dast/reconcile/route.ts
import { type NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { Scan } from "@/models/Scan";
import { Repository } from "@/models/Repository";
import { Observation } from "@/models/Observation";
import { ObservationEvent } from "@/models/ObservationEvent";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";
import { resolveScanScope } from "@/lib/scan-context";

async function findInconsistentDastScanIds(
  tenantId: NonNullable<ReturnType<typeof toObjectId>>,
  filterScanIds?: string[],
) {
  const [validRepos, dastScans] = await Promise.all([
    Repository.find({ tenantId }).select("_id").lean(),
    Scan.find({ tenantId, type: "dast" })
      .select("_id repositoryId projectId repositoryName projectName")
      .lean(),
  ]);

  const validRepoSet = new Set(validRepos.map((r) => String(r._id)));
  const allowFilter =
    Array.isArray(filterScanIds) && filterScanIds.length > 0
      ? new Set(filterScanIds.map(String))
      : null;

  return dastScans
    .filter((s) => {
      if (allowFilter && !allowFilter.has(String(s._id))) return false;
      return (
        !s.repositoryId ||
        !s.projectId ||
        !s.repositoryName ||
        !s.projectName ||
        !validRepoSet.has(String(s.repositoryId))
      );
    })
    .map((s) => s._id);
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = toObjectId(auth.user.tenantId);
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  await connectToDatabase();

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = body.action === "assign" ? "assign" : body.action === "cleanup" ? "cleanup" : null;
  if (!action) {
    return NextResponse.json(
      { error: "Informe action='assign' ou action='cleanup'." },
      { status: 400 },
    );
  }

  const scanIds = Array.isArray(body.scanIds)
    ? body.scanIds.filter((id): id is string => typeof id === "string")
    : undefined;

  const inconsistentScanOids = await findInconsistentDastScanIds(
    tenantId,
    scanIds,
  );

  // Migra resquício legado `dastUrl` -> `scanTargetBaseUrl` e remove `scanType`/`dastScanType`
  const reposWithLegacyDastUrl = await Repository.collection
    .find(
      {
        tenantId,
        dastUrl: { $exists: true, $ne: null },
        $or: [{ scanTargetBaseUrl: { $exists: false } }, { scanTargetBaseUrl: null }],
      },
      { projection: { _id: 1, dastUrl: 1 } },
    )
    .toArray();

  for (const r of reposWithLegacyDastUrl) {
    await Repository.collection.updateOne(
      { _id: r._id, tenantId },
      { $set: { scanTargetBaseUrl: r.dastUrl }, $unset: { dastUrl: "" } },
    );
  }

  await Promise.all([
    Scan.collection.updateMany(
      { tenantId, type: "dast", scanType: { $exists: true } },
      { $unset: { scanType: "" } },
    ),
    Repository.collection.updateMany(
      { tenantId, $or: [{ dastScanType: { $exists: true } }, { dastUrl: { $exists: true } }] },
      { $unset: { dastScanType: "", dastUrl: "" } },
    ),
  ]);

  if (action === "cleanup") {
    const [scanDel, obsByScanDel, orphanObsDel] = await Promise.all([
      inconsistentScanOids.length > 0
        ? Scan.deleteMany({ _id: { $in: inconsistentScanOids }, tenantId })
        : Promise.resolve({ deletedCount: 0 }),
      inconsistentScanOids.length > 0
        ? Observation.deleteMany({
            tenantId,
            scanId: { $in: inconsistentScanOids },
          })
        : Promise.resolve({ deletedCount: 0 }),
      Observation.deleteMany({
        tenantId,
        repository: { $in: ["DAST Scan", "Repositório não vinculado"] },
      }),
    ]);

    if (inconsistentScanOids.length > 0) {
      await ObservationEvent.deleteMany({
        tenantId,
        scanId: { $in: inconsistentScanOids },
      }).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      action: "cleanup",
      removedScans: scanDel.deletedCount ?? 0,
      removedObservations:
        (obsByScanDel.deletedCount ?? 0) + (orphanObsDel.deletedCount ?? 0),
    });
  }

  // action === "assign"
  let scope;
  try {
    scope = await resolveScanScope({
      tenantId,
      teamId: body.teamId,
      projectId: body.projectId,
      repositoryId: body.repositoryId,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Repositório inválido." },
      { status: 404 },
    );
  }

  if (!scope.repository || !scope.projectId || !scope.projectName || !scope.repositoryName) {
    return NextResponse.json(
      { error: "Selecione um Projeto e Repositório válidos para associar." },
      { status: 400 },
    );
  }

  let updatedScans = 0;
  if (inconsistentScanOids.length > 0) {
    if (!scope.repository.scanTargetBaseUrl) {
      const firstLegacyWithUrl = await Scan.findOne({
        _id: { $in: inconsistentScanOids },
        tenantId,
        targetUrl: { $exists: true, $nin: [null, ""] },
      })
        .select("targetUrl")
        .lean();
      if (firstLegacyWithUrl?.targetUrl) {
        await Repository.collection.updateOne(
          { _id: scope.repository._id, tenantId },
          {
            $set: { scanTargetBaseUrl: firstLegacyWithUrl.targetUrl },
            $unset: { dastUrl: "" },
          },
        );
      }
    }

    const scanRes = await Scan.collection.updateMany(
      { _id: { $in: inconsistentScanOids }, tenantId },
      {
        $set: {
          teamId: scope.teamId,
          teamName: scope.teamName,
          projectId: scope.projectId,
          projectName: scope.projectName,
          repositoryId: scope.repositoryId,
          repositoryName: scope.repositoryName,
        },
        $unset: { scanType: "", targetUrl: "" },
      },
    );
    updatedScans = scanRes.modifiedCount ?? 0;
  }

  // Migra observações dos scans corrigidos + quaisquer órfãs "DAST Scan" tratando duplicidade no índice único
  const obsToMigrate = await Observation.find({
    tenantId,
    $or: [
      ...(inconsistentScanOids.length > 0
        ? [{ scanId: { $in: inconsistentScanOids } }]
        : []),
      { repository: { $in: ["DAST Scan", "Repositório não vinculado"] } },
    ],
  })
    .select("_id patternId filePath")
    .lean();

  let migratedObservations = 0;
  for (const obs of obsToMigrate) {
    if (obs.patternId) {
      const collision = await Observation.findOne({
        _id: { $ne: obs._id },
        tenantId,
        patternId: obs.patternId,
        project: scope.projectName,
        repository: scope.repositoryName,
        filePath: obs.filePath,
      })
        .select("_id")
        .lean();

      if (collision) {
        await Observation.deleteOne({ _id: obs._id });
        continue;
      }
    }

    await Observation.updateOne(
      { _id: obs._id },
      {
        $set: {
          project: scope.projectName,
          repository: scope.repositoryName,
        },
      },
    );
    migratedObservations++;
  }

  return NextResponse.json({
    success: true,
    action: "assign",
    updatedScans,
    migratedObservations,
    repositoryName: scope.repositoryName,
    projectName: scope.projectName,
  });
}
