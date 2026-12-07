import type {
  ConnectorContext,
  ConnectorHealth,
  IConnector,
} from "@/lib/scanner/scanner-interface";
import {
  normalizeApmSeverity,
  type ApmSignalNormalized,
} from "@/lib/connectors/apm/apm-correlation";

export interface DynatraceRawEvent {
  traceId?: string;
  spanId?: string;
  eventId?: string;
  kind?: "trace" | "log";
  serviceName: string;
  project?: string;
  repository?: string;
  requestPath?: string;
  httpMethod?: string;
  httpStatusCode?: number;
  severityLevel?: string;
  content?: string;
  stackTrace?: string;
  tags?: string[];
  timestamp?: string | number;
}

/**
 * Normaliza eventos brutos de Traces e Logs do Dynatrace (Davis/AppSec) por `tenantId`.
 */
export function normalizeDynatraceEvents(
  tenantId: string,
  events: DynatraceRawEvent[],
): ApmSignalNormalized[] {
  if (!tenantId) throw new Error("tenantId é obrigatório para ingestão Dynatrace.");

  return events.map((ev, index) => {
    const kind = ev.kind ?? (ev.traceId || ev.spanId ? "trace" : "log");
    const signalId =
      ev.traceId || ev.spanId || ev.eventId || `dt-${Date.now()}-${index}`;

    return {
      tenantId,
      provider: "dynatrace",
      kind,
      signalId: String(signalId),
      service: ev.serviceName,
      project: ev.project,
      repository: ev.repository,
      endpoint: ev.requestPath,
      httpMethod: ev.httpMethod,
      statusCode: ev.httpStatusCode,
      severity: normalizeApmSeverity(ev.severityLevel, ev.httpStatusCode),
      message:
        ev.content || `Dynatrace ${kind} on ${ev.serviceName}`,
      stackTrace: ev.stackTrace,
      tags: Array.isArray(ev.tags) ? ev.tags : [],
      observedAt: ev.timestamp ? new Date(ev.timestamp) : new Date(),
    };
  });
}

export class DynatraceApmConnector implements IConnector {
  readonly id = "dynatrace-appsec";
  readonly category = "apm" as const;
  readonly origin = "dynatrace" as const;
  readonly label = "Dynatrace AppSec";

  async healthCheck(context: ConnectorContext): Promise<ConnectorHealth> {
    if (!context.tenantId) {
      return { ok: false, message: "tenantId ausente para healthCheck Dynatrace." };
    }
    const hasToken = Boolean(context.settings.token || process.env.DYNATRACE_API_TOKEN);
    return {
      ok: hasToken,
      latencyMs: 1,
      message: hasToken
        ? "Conector Dynatrace pronto para ingestão de traces e logs."
        : "Configure token Dynatrace (DYNATRACE_API_TOKEN) nas extensões do Tenant.",
    };
  }
}
