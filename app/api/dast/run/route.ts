// app/api/dast/run/route.ts
import { type NextRequest, NextResponse, after } from "next/server";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";
import { Scan, buildScanId } from "@/models/Scan";
import { Repository } from "@/models/Repository";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";
import { executeDastScanById } from "@/lib/dast/run-dast-job";
import { resolveScanScope, validateHttpUrl } from "@/lib/scan-context";

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = toObjectId(auth.user.tenantId);
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const conn = await connectToDatabase();

    if (
      typeof body.repositoryId !== "string" ||
      !body.repositoryId.trim()
    ) {
      return NextResponse.json(
        {
          error:
            "Associe o scan DAST a um Projeto e Repositório válidos.",
        },
        { status: 400 },
      );
    }

    let scope;
    try {
      scope = await resolveScanScope({
        tenantId,
        teamId: body.teamId,
        projectId: body.projectId,
        repositoryId: body.repositoryId,
      });
    } catch (scopeErr: any) {
      return NextResponse.json(
        { error: scopeErr?.message || "Repositório inválido." },
        { status: 404 },
      );
    }

    if (!scope.repository || !scope.projectId || !scope.projectName) {
      return NextResponse.json(
        {
          error:
            "O repositório selecionado precisa estar vinculado a um Projeto existente.",
        },
        { status: 400 },
      );
    }

    const bodyUrl =
      typeof body.scanTargetBaseUrl === "string"
        ? body.scanTargetBaseUrl.trim()
        : typeof body.targetUrl === "string"
          ? body.targetUrl.trim()
          : "";
    const candidateUrl = bodyUrl || scope.repository.scanTargetBaseUrl || "";

    if (!candidateUrl) {
      return NextResponse.json(
        {
          error:
            "Informe a URL alvo ou cadastre `scanTargetBaseUrl` neste repositório.",
        },
        { status: 400 },
      );
    }

    const validatedUrl = validateHttpUrl(candidateUrl);
    if (validatedUrl.ok === false) {
      return NextResponse.json({ error: validatedUrl.error }, { status: 400 });
    }
    const rawUrl = validatedUrl.url;

    const ignoreSsl =
      body.ignoreSsl !== undefined
        ? Boolean(body.ignoreSsl)
        : Boolean(scope.repository.dastIgnoreSsl);

    // Fonte única de verdade: persiste sempre `scanTargetBaseUrl` e `dastIgnoreSsl` no Repository
    // evitando duplicidade/divergência com o documento Scan.
    await Repository.collection.updateOne(
      { _id: scope.repository._id, tenantId },
      {
        $set: {
          scanTargetBaseUrl: rawUrl,
          dastIgnoreSsl: ignoreSsl,
        },
        $unset: { dastUrl: "", dastScanType: "" },
      },
    );

    // Evita flood / duplo disparo para o mesmo repositório enquanto já houver scan ativo recente
    const existingActive = await Scan.findOne({
      tenantId,
      type: "dast",
      repositoryId: scope.repositoryId,
      status: { $in: ["pending", "running"] },
      scanDate: { $gte: new Date(Date.now() - 30_000) },
    }).lean();

    if (existingActive) {
      return NextResponse.json(
        {
          error:
            "Já existe um scan DAST ativo para este repositório. Aguarde a conclusão antes de re-executar.",
        },
        { status: 409 },
      );
    }

    const _id = new mongoose.Types.ObjectId();
    const scanDate = new Date();
    const scanId = buildScanId(_id, scanDate);

    const scan = await Scan.create({
      _id,
      scanId,
      tenantId,
      type: "dast",
      origin: "zap",
      scanDate,
      status: "pending",
      teamId: scope.teamId,
      teamName: scope.teamName,
      projectId: scope.projectId,
      projectName: scope.projectName,
      repositoryId: scope.repositoryId,
      repositoryName: scope.repositoryName,
      ignoreSsl,
      progress: {
        completed: 0,
        total: 100,
        stage: "queued",
        message: "Aguardando execução DAST",
      },
    });

    // Garante persistência dos campos mesmo se o modelo em dev HMR estiver em cache
    await Scan.collection.updateOne(
      { _id: scan._id },
      {
        $set: {
          teamId: scope.teamId,
          teamName: scope.teamName,
          projectId: scope.projectId,
          projectName: scope.projectName,
          repositoryId: scope.repositoryId,
          repositoryName: scope.repositoryName,
          progress: {
            completed: 0,
            total: 100,
            stage: "queued",
            message: "Aguardando execução DAST",
          },
        },
      },
    );

    // Executa em background via Next.js `after()` com claim atômico.
    // Se o worker externo (`debitboard-dast-worker`) já tiver reivindicado, é no-op.
    after(async () => {
      try {
        const activeConn = conn.db ? conn : await connectToDatabase();
        if (activeConn.db) {
          await executeDastScanById(activeConn.db as any, scan._id);
        }
      } catch (err) {
        console.error("[DAST after] Falha ao processar scan:", err);
      }
    });

    return NextResponse.json(
      {
        success: true,
        jobId: scan._id.toString(),
        scanId: scan.scanId,
        targetUrl: rawUrl,
        scanTargetBaseUrl: rawUrl,
        repositoryId: scope.repositoryId?.toString() ?? null,
        repositoryName: scope.repositoryName,
        projectName: scope.projectName,
        teamName: scope.teamName,
      },
      { status: 201 },
    );
  } catch (error: any) {
    console.error("[DAST] Erro ao criar job:", error);
    return NextResponse.json(
      { error: error.message || "Erro interno ao agendar scan" },
      { status: 500 },
    );
  }
}
