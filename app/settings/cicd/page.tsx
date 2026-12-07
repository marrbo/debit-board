"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, Save, Webhook, CheckCircle2, AlertTriangle } from "lucide-react";
import PageHeader from "@/components/PageHeader/Header";
import type { BreakBuildSeverity } from "@/types/ICicdPolicy";

interface PolicyState {
  enabled: boolean;
  failOnSeverity: BreakBuildSeverity;
  maxCritical: number;
  maxHigh: number;
  maxMedium: number;
  minConfidence: number;
  postPrComment: boolean;
}

const DEFAULT_STATE: PolicyState = {
  enabled: true,
  failOnSeverity: "high",
  maxCritical: 0,
  maxHigh: 0,
  maxMedium: 10,
  minConfidence: 0.7,
  postPrComment: true,
};

export default function CicdSettingsPage() {
  const [policy, setPolicy] = useState<PolicyState>(DEFAULT_STATE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  useEffect(() => {
    fetch("/api/cicd/policy")
      .then((r) => r.json())
      .then((json) => {
        if (json?.policy) {
          setPolicy({
            enabled: Boolean(json.policy.enabled),
            failOnSeverity: json.policy.failOnSeverity ?? "high",
            maxCritical: Number(json.policy.maxCritical ?? 0),
            maxHigh: Number(json.policy.maxHigh ?? 0),
            maxMedium: Number(json.policy.maxMedium ?? 10),
            minConfidence: Number(json.policy.minConfidence ?? 0.7),
            postPrComment: Boolean(json.policy.postPrComment ?? true),
          });
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/cicd/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(policy),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ type: "err", msg: data?.error || "Falha ao salvar política." });
      } else {
        setFeedback({ type: "ok", msg: "Política de Break Build salva para o Tenant." });
      }
    } catch {
      setFeedback({ type: "err", msg: "Erro de rede ao salvar política." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto">
      <PageHeader
        title="Política CI/CD & PR Gate"
        subtitle="Break build configurável por severidade e webhooks de Pull Request"
        icon={<ShieldCheck className="w-6 h-6" />}
      />

      <form
        onSubmit={handleSave}
        className="mt-6 rounded-xl border border-border bg-surface p-6 space-y-5"
        aria-label="Configuração da política de Break Build CI/CD"
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-heading">
              Gate de Segurança em Pull Requests
            </h2>
            <p className="text-xs text-muted">
              Bloqueia merges via <code>POST /api/webhooks/pr</code> quando os limites do Tenant forem excedidos.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-sm text-heading cursor-pointer">
            <input
              type="checkbox"
              checked={policy.enabled}
              onChange={(e) => setPolicy((p) => ({ ...p, enabled: e.target.checked }))}
              className="rounded border-border"
            />
            <span>Gate ativo</span>
          </label>
        </div>

        {loading ? (
          <p className="text-xs font-mono text-muted">Carregando política do Tenant...</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="failOnSeverity" className="block text-xs font-mono text-muted mb-1">
                Severidade mínima para Break Build
              </label>
              <select
                id="failOnSeverity"
                value={policy.failOnSeverity}
                onChange={(e) =>
                  setPolicy((p) => ({
                    ...p,
                    failOnSeverity: e.target.value as BreakBuildSeverity,
                  }))
                }
                className="w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-heading"
              >
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>

            <div>
              <label htmlFor="maxCritical" className="block text-xs font-mono text-muted mb-1">
                Máximo Critical
              </label>
              <input
                id="maxCritical"
                type="number"
                min={0}
                value={policy.maxCritical}
                onChange={(e) =>
                  setPolicy((p) => ({ ...p, maxCritical: Number(e.target.value) || 0 }))
                }
                className="w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-heading"
              />
            </div>

            <div>
              <label htmlFor="maxHigh" className="block text-xs font-mono text-muted mb-1">
                Máximo High
              </label>
              <input
                id="maxHigh"
                type="number"
                min={0}
                value={policy.maxHigh}
                onChange={(e) =>
                  setPolicy((p) => ({ ...p, maxHigh: Number(e.target.value) || 0 }))
                }
                className="w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-heading"
              />
            </div>

            <div>
              <label htmlFor="maxMedium" className="block text-xs font-mono text-muted mb-1">
                Máximo Medium
              </label>
              <input
                id="maxMedium"
                type="number"
                min={0}
                value={policy.maxMedium}
                onChange={(e) =>
                  setPolicy((p) => ({ ...p, maxMedium: Number(e.target.value) || 0 }))
                }
                className="w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-heading"
              />
            </div>

            <div>
              <label htmlFor="minConfidence" className="block text-xs font-mono text-muted mb-1">
                Confiança mínima anti-FP (0..1)
              </label>
              <input
                id="minConfidence"
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={policy.minConfidence}
                onChange={(e) =>
                  setPolicy((p) => ({ ...p, minConfidence: Number(e.target.value) || 0.7 }))
                }
                className="w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-heading"
              />
            </div>

            <div className="flex items-end pb-2">
              <label className="inline-flex items-center gap-2 text-sm text-heading cursor-pointer">
                <input
                  type="checkbox"
                  checked={policy.postPrComment}
                  onChange={(e) =>
                    setPolicy((p) => ({ ...p, postPrComment: e.target.checked }))
                  }
                  className="rounded border-border"
                />
                <span>Gerar comentário Markdown no PR</span>
              </label>
            </div>
          </div>
        )}

        {feedback && (
          <div
            role="status"
            className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-mono ${
              feedback.type === "ok"
                ? "bg-success/10 text-success border border-success/30"
                : "bg-error/10 text-error border border-error/30"
            }`}
          >
            {feedback.type === "ok" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.msg}</span>
          </div>
        )}

        <div className="flex items-center justify-between pt-2 border-t border-border">
          <div className="flex items-center gap-2 text-xs font-mono text-muted">
            <Webhook className="w-4 h-4 text-brand" />
            <span>Webhook: POST /api/webhooks/pr</span>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? "Salvando..." : "Salvar Política"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
