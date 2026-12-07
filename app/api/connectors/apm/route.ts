import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { connectToDatabase } from "@/lib/mongodb";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { ApmSignal } from "@/models/ApmSignal";
import { Observation } from "@/models/Observation";
import {
  correlateApmSignalsWithFindings,
  inferFindingLayer,
  type ApmSignalNormalized,
  type CorrelatableFinding,
} from "@/lib/connectors/apm/apm-correlation";
import {
  normalizeDatadogEvents,
  type DatadogRawEvent,
} from "@/lib/connectors/apm/datadog-connector";
import {
  normalizeDynatraceEvents,
  type DynatraceRawEvent,
} from "@/lib/connectors/apm/dynatrace-connector";
import { normalizeSeverity } from "@/lib/connectors/connector-manifest";

const IngestApmSchema = z.object({
  provider: z.enum(["datadog", "dynatrace"]),
  events: z.array(z.record(z.string(), z.unknown())).min(1),
});

/**
 * GET /api/connectors/apm
 * Lista sinais APM (Datadog/Dynatrace) e suas correlações para o Tenant autenticado.
 */
export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json({ error: "tenantId é obrigatório" }, { status: 400 });
  }

  await connectToDatabase();

  const { searchParams } = new URL(req.url);
  const provider = searchParams.get("provider");
  const kind = searchParams.get("kind");
  const service = searchParams.get("service");

  const filter: Record<string, unknown> = { tenantId };
  if (provider === "datadog" || provider === "dynatrace") filter.provider = provider;
  if (kind === "trace" || kind === "log") filter.kind = kind;
  if (service) filter.service = service;

  const signals = await ApmSignal.find(filter)
    .sort({ observedAt: -1 })
    .limit(100)
    .lean();

  return NextResponse.json({
    tenantId: String(tenantId),
    count: signals.length,
    data: signals,
  });
}

/**
 * POST /api/connectors/apm
 * Ingestão de Traces e Logs (Datadog / Dynatrace) por `tenantId` com correlação
 * automática contra achados DAST, SAST, IAST e SCA.
 */
export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json({ error: "tenantId é obrigatório" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Payload JSON inválido" }, { status: 400 });
  }

  const parsed = IngestApmSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Dados inválidos", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const tenantStr = String(tenantId);
  const { provider, events } = parsed.data;

  const normalized: ApmSignalNormalized[] =
    provider === "datadog"
      ? normalizeDatadogEvents(tenantStr, events as unknown as DatadogRawEvent[])
      : normalizeDynatraceEvents(tenantStr, events as unknown as DynatraceRawEvent[]);

  await connectToDatabase();

  const openObservations = await Observation.find(
    { tenantId, status: "open" },
    {
      _id: 1,
      patternName: 1,
      category: 1,
      severity: 1,
      project: 1,
      repository: 1,
      filePath: 1,
      url: 1,
      origin: 1,
      cve: 1,
      cwe: 1,
    },
  )
    .limit(500)
    .lean();

  const findings: CorrelatableFinding[] = openObservations.map((obs) => {
    const o = obs as unknown as Record<string, unknown>;
    return {
      id: String(o._id),
      tenantId: tenantStr,
      source: inferFindingLayer(
        typeof o.origin === "string" ? o.origin : undefined,
        typeof o.category === "string" ? o.category : undefined,
      ),
      title: String(o.patternName ?? o.category ?? "Observation"),
      severity: normalizeSeverity(typeof o.severity === "string" ? o.severity : undefined),
      project: typeof o.project === "string" ? o.project : undefined,
      repository: typeof o.repository === "string" ? o.repository : undefined,
      filePath: typeof o.filePath === "string" ? o.filePath : undefined,
      url: typeof o.url === "string" ? o.url : undefined,
      cve: typeof o.cve === "string" ? o.cve : undefined,
      cwe: typeof o.cwe === "string" ? o.cwe : undefined,
    };
  });

  const correlations = correlateApmSignalsWithFindings(tenantStr, normalized, findings);

  let upserted = 0;
  for (const sig of normalized) {
    const sigMatches = correlations
      .filter((m) => m.signalId === sig.signalId)
      .map((m) => ({
        observationId: m.findingId,
        source: m.findingSource,
        title: m.findingTitle,
        matchReason: m.matchReasons.join(", "),
        confidence: m.confidence,
      }));

    await ApmSignal.findOneAndUpdate(
      { tenantId, provider: sig.provider, signalId: sig.signalId },
      {
        $set: {
          ...sig,
          tenantId,
          correlatedFindings: sigMatches,
        },
      },
      { upsert: true, new: true },
    );
    upserted++;
  }

  return NextResponse.json({
    tenantId: tenantStr,
    provider,
    ingestedCount: upserted,
    correlationsCount: correlations.length,
    correlations,
  });
}
