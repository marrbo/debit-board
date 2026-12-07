import { NextResponse, type NextRequest } from "next/server";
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
import {
  isRecord,
  isValidationFailure as isFail,
  validationFailure as fail,
  type ValidationIssue as Issue,
  type ValidationResult,
} from "@/lib/validation/validation";

type IngestApm =
  | { provider: "datadog"; events: DatadogRawEvent[] }
  | { provider: "dynatrace"; events: DynatraceRawEvent[] };

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isOptionalTimestamp(value: unknown): boolean {
  return (
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number"
  );
}

function isDatadogRawEvent(value: unknown): value is DatadogRawEvent {
  if (!isRecord(value) || typeof value.service !== "string") return false;
  if (
    value.type !== undefined &&
    value.type !== "trace" &&
    value.type !== "log"
  ) return false;
  if (
    !isOptionalString(value.trace_id) ||
    !isOptionalString(value.span_id) ||
    !isOptionalString(value.id) ||
    !isOptionalString(value.project) ||
    !isOptionalString(value.repository) ||
    !isOptionalString(value.resource) ||
    !isOptionalString(value.status) ||
    !isOptionalString(value.message) ||
    !isOptionalTimestamp(value.timestamp) ||
    (value.tags !== undefined &&
      (!Array.isArray(value.tags) ||
        !value.tags.every((tag: unknown) => typeof tag === "string")))
  ) return false;
  if (value.http !== undefined) {
    if (!isRecord(value.http)) return false;
    if (
      !isOptionalString(value.http.url) ||
      !isOptionalString(value.http.method) ||
      (value.http.status_code !== undefined &&
        typeof value.http.status_code !== "number")
    ) return false;
  }
  if (value.error !== undefined) {
    if (!isRecord(value.error)) return false;
    if (
      !isOptionalString(value.error.stack) ||
      !isOptionalString(value.error.message)
    ) return false;
  }
  return true;
}

function isDynatraceRawEvent(value: unknown): value is DynatraceRawEvent {
  if (!isRecord(value) || typeof value.serviceName !== "string") return false;
  if (
    value.kind !== undefined &&
    value.kind !== "trace" &&
    value.kind !== "log"
  ) return false;
  return (
    isOptionalString(value.traceId) &&
    isOptionalString(value.spanId) &&
    isOptionalString(value.eventId) &&
    isOptionalString(value.project) &&
    isOptionalString(value.repository) &&
    isOptionalString(value.requestPath) &&
    isOptionalString(value.httpMethod) &&
    (value.httpStatusCode === undefined ||
      typeof value.httpStatusCode === "number") &&
    isOptionalString(value.severityLevel) &&
    isOptionalString(value.content) &&
    isOptionalString(value.stackTrace) &&
    isOptionalTimestamp(value.timestamp) &&
    (value.tags === undefined ||
      (Array.isArray(value.tags) &&
        value.tags.every((tag: unknown) => typeof tag === "string")))
  );
}

function validateIngestApm(input: unknown): ValidationResult<IngestApm> {
  if (!isRecord(input)) {
    return fail([{ path: [], message: "Payload inválido" }]);
  }
  const o = input;
  const issues: Issue[] = [];

  let provider: IngestApm["provider"] = "datadog";
  if (o.provider !== "datadog" && o.provider !== "dynatrace") {
    issues.push({
      path: ["provider"],
      message: "provider deve ser 'datadog' ou 'dynatrace'",
    });
  } else {
    provider = o.provider;
  }

  let eventValues: unknown[] = [];
  if (!Array.isArray(o.events) || o.events.length < 1) {
    issues.push({
      path: ["events"],
      message: "events deve ser um array com ao menos 1 item",
    });
  } else {
    eventValues = o.events;
  }

  if (provider === "datadog") {
    const events: DatadogRawEvent[] = [];
    eventValues.forEach((event, index) => {
      if (isDatadogRawEvent(event)) events.push(event);
      else {
        issues.push({
          path: ["events", String(index)],
          message: "evento inválido para datadog",
        });
      }
    });
    if (issues.length > 0) return fail(issues);
    return { success: true, data: { provider, events } };
  }

  const events: DynatraceRawEvent[] = [];
  eventValues.forEach((event, index) => {
    if (isDynatraceRawEvent(event)) events.push(event);
    else {
      issues.push({
        path: ["events", String(index)],
        message: "evento inválido para dynatrace",
      });
    }
  });
  if (issues.length > 0) return fail(issues);
  return { success: true, data: { provider, events } };
}

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json(
      { error: "tenantId é obrigatório" },
      { status: 400 },
    );
  }

  await connectToDatabase();

  const { searchParams } = new URL(req.url);
  const provider = searchParams.get("provider");
  const kind = searchParams.get("kind");
  const service = searchParams.get("service");

  const filter: Record<string, unknown> = { tenantId };
  if (provider === "datadog" || provider === "dynatrace")
    filter.provider = provider;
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

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json(
      { error: "tenantId é obrigatório" },
      { status: 400 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Payload JSON inválido" },
      { status: 400 },
    );
  }

  const parsed = validateIngestApm(body);
  if (isFail(parsed)) {
    return NextResponse.json(
      { error: "Dados inválidos", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const tenantStr = String(tenantId);
  const { provider, events } = parsed.data;

  const normalized: ApmSignalNormalized[] =
    provider === "datadog"
      ? normalizeDatadogEvents(tenantStr, events)
      : normalizeDynatraceEvents(tenantStr, events);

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
    const observation: Record<string, unknown> = isRecord(obs) ? obs : {};
    return {
      id: String(observation._id),
      tenantId: tenantStr,
      source: inferFindingLayer(
        typeof observation.origin === "string" ? observation.origin : undefined,
        typeof observation.category === "string"
          ? observation.category
          : undefined,
      ),
      title: String(
        observation.patternName ?? observation.category ?? "Observation",
      ),
      severity: normalizeSeverity(
        typeof observation.severity === "string"
          ? observation.severity
          : undefined,
      ),
      project:
        typeof observation.project === "string"
          ? observation.project
          : undefined,
      repository:
        typeof observation.repository === "string"
          ? observation.repository
          : undefined,
      filePath:
        typeof observation.filePath === "string"
          ? observation.filePath
          : undefined,
      url: typeof observation.url === "string" ? observation.url : undefined,
      cve: typeof observation.cve === "string" ? observation.cve : undefined,
      cwe: typeof observation.cwe === "string" ? observation.cwe : undefined,
    };
  });

  const correlations = correlateApmSignalsWithFindings(
    tenantStr,
    normalized,
    findings,
  );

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
      { $set: { ...sig, tenantId, correlatedFindings: sigMatches } },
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
