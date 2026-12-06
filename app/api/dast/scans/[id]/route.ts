// app/api/dast/scans/[id]/route.ts
import { type NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { Scan } from "@/models/Scan";
import { Observation } from "@/models/Observation";
import { VulnerabilityPattern } from "@/models/VulnerabilityPattern";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";
import { attachScanTargets } from "@/lib/scan-context";

type RouteContext = { params: Promise<{ id: string }> };

const SEVERITY_LABEL_MAP: Record<string, string> = {
  critical: "Crítica",
  high: "Alta",
  medium: "Média",
  low: "Baixa",
};

export async function GET(_req: NextRequest, context: RouteContext) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = toObjectId(auth.user.tenantId);
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  try {
    const { id } = await context.params;
    const scanObjId = toObjectId(id);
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

    await attachScanTargets(tenantId, [scan]);

    const observations = await Observation.find({
      scanId: scan._id,
      tenantId,
    }).lean();

    const patternIds = observations
      .map((o) => o.patternId)
      .filter((pid): pid is NonNullable<typeof pid> => Boolean(pid));

    const patterns = patternIds.length
      ? await VulnerabilityPattern.find({ _id: { $in: patternIds } })
          .select("_id name description recommendation externalLink externalLinkCWE")
          .lean()
      : [];

    const patternMap = new Map(patterns.map((p) => [p._id.toString(), p]));

    const baseTarget = scan.targetUrl ? scan.targetUrl.replace(/\/$/, "") : "";
    const findings = observations.map((obs) => {
      const pattern = obs.patternId
        ? patternMap.get(obs.patternId.toString())
        : undefined;
      return {
        name: pattern?.name ?? obs.query ?? obs.fileName,
        severity: SEVERITY_LABEL_MAP[obs.severity] ?? "Média",
        url: obs.filePath ? `${baseTarget}${obs.filePath}` : scan.targetUrl,
        evidence: obs.snippet ?? undefined,
        description: pattern?.description ?? undefined,
        solution: pattern?.recommendation ?? undefined,
        reference:
          pattern?.externalLinkCWE ?? pattern?.externalLink ?? undefined,
      };
    });

    return NextResponse.json({
      ...scan,
      _id: scan._id.toString(),
      createdAt: scan.createdAt ?? scan.scanDate,
      ignoreSsl: Boolean(scan.ignoreSsl),
      error: scan.errorMessage ?? undefined,
      findings,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
