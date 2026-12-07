import type {
  ConnectorContext,
  ConnectorHealth,
  IConnector,
} from "@/lib/scanner/scanner-interface";
import {
  normalizeApmSeverity,
  type ApmSignalNormalized,
} from "@/lib/connectors/apm/apm-correlation";

export interface DatadogRawEvent {
  trace_id?: string;
  span_id?: string;
  id?: string;
  type?: "trace" | "log";
  service: string;
  project?: string;
  repository?: string;
  resource?: string;
  http?: {
    url?: string;
    method?: string;
    status_code?: number;
  };
  status?: string;
  message?: string;
  error?: {
    stack?: string;
    message?: string;
  };
  tags?: string[];
  timestamp?: string | number;
}

/**
 * Normaliza eventos brutos de Traces e Logs do Datadog para o formato canônico ASPM.
 */
export function normalizeDatadogEvents(
  tenantId: string,
  events: DatadogRawEvent[],
): ApmSignalNormalized[] {
  if (!tenantId) throw new Error("tenantId é obrigatório para ingestão Datadog.");

  return events.map((ev, index) => {
    const kind = ev.type ?? (ev.trace_id || ev.span_id ? "trace" : "log");
    const signalId =
      ev.trace_id || ev.span_id || ev.id || `dd-${Date.now()}-${index}`;
    const statusCode = ev.http?.status_code;
    const message =
      ev.message || ev.error?.message || ev.resource || `Datadog ${kind} on ${ev.service}`;

    return {
      tenantId,
      provider: "datadog",
      kind,
      signalId: String(signalId),
      service: ev.service,
      project: ev.project,
      repository: ev.repository,
      endpoint: ev.http?.url ?? ev.resource,
      httpMethod: ev.http?.method,
      statusCode,
      severity: normalizeApmSeverity(ev.status, statusCode),
      message,
      stackTrace: ev.error?.stack,
      tags: Array.isArray(ev.tags) ? ev.tags : [],
      observedAt: ev.timestamp ? new Date(ev.timestamp) : new Date(),
    };
  });
}

export class DatadogApmConnector implements IConnector {
  readonly id = "datadog-security";
  readonly category = "apm" as const;
  readonly origin = "datadog" as const;
  readonly label = "Datadog AppSec & APM";

  async healthCheck(context: ConnectorContext): Promise<ConnectorHealth> {
    if (!context.tenantId) {
      return { ok: false, message: "tenantId ausente para healthCheck Datadog." };
    }
    const hasToken = Boolean(context.settings.token || process.env.DATADOG_API_KEY);
    return {
      ok: hasToken,
      latencyMs: 1,
      message: hasToken
        ? "Conector Datadog pronto para ingestão de traces e logs."
        : "Configure token Datadog (DATADOG_API_KEY) nas extensões do Tenant.",
    };
  }
}
