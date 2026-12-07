"use client";

import { useCallback, useEffect, useState } from "react";
import { Puzzle, CheckCircle2, Clock, Settings2, Cpu } from "lucide-react";
import PageHeader from "@/components/PageHeader/Header";
import ConnectorConfigDrawer from "@/components/connectors/ConnectorConfigDrawer";
import type { ConnectorManifest } from "@/lib/connectors/connector-manifest";

interface ConnectorItem extends ConnectorManifest {
  installed: boolean;
  enabled?: boolean;
  configured?: boolean;
  profilesCount?: number;
}

export default function ConnectorsSettingsPage() {
  const [connectors, setConnectors] = useState<ConnectorItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<ConnectorItem | null>(null);

  const loadConnectors = useCallback(() => {
    fetch("/api/connectors")
      .then((r) => r.json())
      .then((json) => {
        if (Array.isArray(json?.data)) {
          const list = json.data as ConnectorItem[];
          setConnectors(list);

          const params = new URLSearchParams(window.location.search);
          const targetId = params.get("connector");
          if (targetId) {
            const match = list.find((c) => c.id === targetId);
            if (match) setSelected(match);
          }
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadConnectors();
  }, [loadConnectors]);

  return (
    <div className="max-w-6xl mx-auto">
      <PageHeader
        title="Conectores & Extensões"
        subtitle="Manifestos versionados SAST, DAST, SCA, APM e Motores de IA por Tenant"
        icon={<Puzzle className="w-6 h-6" />}
      />

      {loading ? (
        <p className="mt-6 text-xs font-mono text-muted">
          Carregando manifestos de conectores...
        </p>
      ) : (
        <div className="mt-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {connectors.map((c) => (
            <article
              key={c.id}
              className="rounded-xl border border-border bg-surface p-4 flex flex-col justify-between gap-3"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-heading">{c.name}</h2>
                    <p className="text-[11px] font-mono text-muted">
                      {c.vendor} · v{c.version}
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-mono uppercase ${
                      c.installed && c.enabled !== false
                        ? "bg-success/15 text-success"
                        : "bg-elevated text-muted"
                    }`}
                  >
                    {c.installed && c.enabled !== false ? (
                      <>
                        <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                        Ativo
                      </>
                    ) : (
                      <>
                        <Clock className="w-3 h-3" aria-hidden="true" />
                        {c.installed ? "Pausado" : "Extensão"}
                      </>
                    )}
                  </span>
                </div>

                <p className="mt-2 text-xs text-body leading-relaxed">
                  {c.description}
                </p>
              </div>

              <div className="space-y-3 pt-2 border-t border-border/60">
                <div className="flex flex-wrap gap-1">
                  <span className="px-1.5 py-0.5 rounded bg-brand/10 text-brand text-[10px] font-mono uppercase">
                    {c.category}
                  </span>
                  {c.capabilities.map((cap) => (
                    <span
                      key={cap}
                      className="px-1.5 py-0.5 rounded bg-elevated text-muted text-[10px] font-mono"
                    >
                      {cap}
                    </span>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono">
                    {c.configured && (
                      <span className="px-1.5 py-0.5 rounded bg-success/15 text-success">
                        Configurado
                      </span>
                    )}
                    {typeof c.profilesCount === "number" && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-elevated text-muted">
                        <Cpu className="w-3 h-3" aria-hidden="true" />
                        {c.profilesCount} perfil(is)
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setSelected(c)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border bg-elevated text-xs font-medium text-heading hover:border-brand hover:text-brand transition-colors"
                  >
                    <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Configurar
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      <ConnectorConfigDrawer
        connector={selected}
        isOpen={Boolean(selected)}
        onClose={() => setSelected(null)}
        onSaved={loadConnectors}
      />
    </div>
  );
}
