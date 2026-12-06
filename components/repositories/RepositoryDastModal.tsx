"use client";

import { useState } from "react";
import { Globe, Loader2, Play, Save, X } from "lucide-react";

export interface RepositoryDastTarget {
  _id: string;
  name: string;
  scanTargetBaseUrl?: string | null;
  dastIgnoreSsl?: boolean;
  project?: { _id?: string; name?: string };
  team?: { _id?: string; name?: string };
}

interface RepositoryDastModalProps {
  repository: RepositoryDastTarget | null;
  onClose: () => void;
  onSaved: (repository: RepositoryDastTarget, savedUrl: string) => void;
  onRunDast?: (
    repositoryId: string,
    override?: { targetUrl: string; ignoreSsl: boolean },
  ) => Promise<void>;
}

export default function RepositoryDastModal({
  repository,
  onClose,
  onSaved,
  onRunDast,
}: RepositoryDastModalProps) {
  const [scanTargetBaseUrl, setScanTargetBaseUrl] = useState(
    repository?.scanTargetBaseUrl || "",
  );
  const [ignoreSsl, setIgnoreSsl] = useState(
    Boolean(repository?.dastIgnoreSsl),
  );
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!repository) return null;

  const persistUrl = async (): Promise<boolean> => {
    setError(null);
    const trimmed = scanTargetBaseUrl.trim();
    if (!trimmed) {
      setError("Informe uma URL HTTP/HTTPS para o DAST.");
      return false;
    }

    const res = await fetch(`/api/repositories/${repository._id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scanTargetBaseUrl: trimmed,
        dastIgnoreSsl: ignoreSsl,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Falha ao salvar URL DAST no repositório.");
      return false;
    }
    return true;
  };

  const handleSave = async () => {
    if (saving || running) return;
    setSaving(true);
    try {
      const ok = await persistUrl();
      if (ok) {
        onSaved(repository, scanTargetBaseUrl.trim());
        onClose();
      }
    } catch {
      setError("Erro de comunicação ao salvar URL.");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndRun = async () => {
    if (saving || running || !onRunDast) return;
    setRunning(true);
    try {
      const ok = await persistUrl();
      if (!ok) return;
      const savedUrl = scanTargetBaseUrl.trim();
      onSaved(repository, savedUrl);
      await onRunDast(repository._id, {
        targetUrl: savedUrl,
        ignoreSsl,
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Falha ao iniciar scan DAST.",
      );
    } finally {
      setRunning(false);
    }
  };

  const busy = saving || running;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Configurar URL DAST - ${repository.name}`}
        className="w-full max-w-lg rounded-xl bg-elevated border border-default shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-default bg-surface">
          <div>
            <h2 className="text-base font-bold text-heading">
              URL DAST do Repositório
            </h2>
            <p className="text-xs text-muted mt-0.5">
              {repository.team?.name ? `${repository.team.name} · ` : ""}
              {repository.project?.name ? `${repository.project.name} · ` : ""}
              <span className="font-mono text-heading">{repository.name}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="btn-ghost p-1.5"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {error && (
            <div className="text-xs text-error bg-error-50 dark:bg-error-500/10 border border-error/30 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <div>
            <label
              htmlFor="repo-dast-url"
              className="block text-xs font-medium text-heading mb-1"
            >
              URL Alvo
            </label>
            <div className="relative">
              <Globe className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="repo-dast-url"
                type="url"
                value={scanTargetBaseUrl}
                onChange={(e) => setScanTargetBaseUrl(e.target.value)}
                placeholder="https://app.exemplo.com"
                disabled={busy}
                className="w-full bg-page border border-default rounded-lg pl-9 pr-3 py-2 text-sm text-heading focus:outline-none focus:border-brand"
              />
            </div>
            <p className="text-[11px] text-muted mt-1.5">
              Salva em <code className="font-mono">scanTargetBaseUrl</code> do
              repositório. O OWASP ZAP executará automaticamente um scan
              completo (Spider, AJAX Spider, Análise Passiva e Active Scan).
            </p>
          </div>

          <label className="flex items-center gap-2 text-xs text-body cursor-pointer">
            <input
              type="checkbox"
              checked={ignoreSsl}
              disabled={busy}
              onChange={(e) => setIgnoreSsl(e.target.checked)}
              className="w-4 h-4 rounded border-default accent-brand"
            />
            <span>Ignorar erros de certificado SSL/TLS</span>
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-default bg-surface">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="btn-secondary"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={busy || !scanTargetBaseUrl.trim()}
            className="btn-secondary inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Save className="w-4 h-4" />
            )}
            Salvar URL
          </button>
          {onRunDast && (
            <button
              type="button"
              onClick={handleSaveAndRun}
              disabled={busy || !scanTargetBaseUrl.trim()}
              className="btn-primary inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4" />
              )}
              Salvar e Iniciar DAST
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
