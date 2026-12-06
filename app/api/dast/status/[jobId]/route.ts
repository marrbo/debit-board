// app/api/dast/status/[jobId]/route.ts
import { type NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { Scan } from "@/models/Scan";
import { Observation } from "@/models/Observation";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";

type RouteContext = { params: Promise<{ jobId: string }> };

export async function GET(_req: NextRequest, context: RouteContext) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = toObjectId(auth.user.tenantId);
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  try {
    const { jobId } = await context.params;
    const scanObjId = toObjectId(jobId);

    if (!scanObjId) {
      return NextResponse.json({ error: "ID inválido" }, { status: 400 });
    }

    await connectToDatabase();

    const scan = await Scan.findOne({
      _id: scanObjId,
      tenantId,
      type: "dast",
    }).lean();

    if (!scan) {
      return NextResponse.json(
        { error: "Scan não encontrado" },
        { status: 404 },
      );
    }

    const findingsCount = await Observation.countDocuments({
      scanId: scan._id,
      tenantId,
    });

    return NextResponse.json({
      success: true,
      status: scan.status,
      totalOccurrences: scan.totalOccurrences ?? findingsCount,
      error: scan.errorMessage ?? null,
    });
  } catch (error: any) {
    console.error("[DAST] Erro ao buscar status:", error);
    return NextResponse.json(
      { error: error.message || "Erro interno ao buscar status" },
      { status: 500 },
    );
  }
}
