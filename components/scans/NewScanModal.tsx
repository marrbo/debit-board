"use client";

import { useState } from "react";
import {
  CheckCircle2,
  Code2,
  Globe,
  Loader2,
  Play,
  Save,
  SearchCode,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import RepoScopeSelector, {
  type RepoScopeSelection,
} from "@/components/scans/RepoScopeSelector";

export type UnifiedScanType = "sast" | "dast" | "azure-search-code";

export interface DastRunPayload {
  targetUrl: string;
  ignoreSsl: boolean;
  teamId?: string | null;
  projectId?: string | null;
  repositoryId: string;
}

interface NewScanModalProps {
  isOpen: boolean;
  initialType?: UnifiedScanType;
  initialScope?: RepoScopeSelection | null;
  initialDastUrl?: string | null;
  onClose: () => void;
  onSelectSast: (scope?: RepoScopeSelection | null) => void;
  onRunDast: (payload: DastRunPayload) => Promise<void>;
  onOpenAzureSearch: (initialQuery: string) => void;
  submittingDast?: boolean;
}

const SCAN_TYPES: Array<{
  id: UnifiedScanType;
  title: string;
  badge: string;
  description: string;
  icon: typeof ShieldCheck;
}> = [
  {
    id: "sast",
    title: "SAST",
    badge: "Azure Search Code",
    description:
      "Varredura estática automatizada baseada nos Vulnerability Patterns ativos do tenant.",
    icon: ShieldCheck,
  },
  {
    id: "dast",
    title: "DAST",
    badge: "OWASP ZAP",
    description:
      "Varredura dinâmica completa (Spider, AJAX Spider e Active Scan) integrada ao repositório.",
    icon: ShieldAlert,
  },
  {
    id: "azure-search-code",
    title: "Azure Code Search",
    badge: "Busca Interativa",
    description:
      "Consulta ad-hoc em tempo real nos repositórios do Azure DevOps com gráficos e exportação.",
    icon: SearchCode,
  },
];

export default function NewScanModal({
  isOpen,
  initialType = "sast",
  initialScope = null,
  initialDastUrl = null,
  onClose,
  onSelectSast,
  onRunDast,
  onOpenAzureSearch,
  submittingDast = false,
}: NewScanModalProps) {
  const [selectedType, setSelectedType] =
    useState<UnifiedScanType>(initialType);

  // Escopo compartilhado Time > Projeto > Repositório (SAST e DAST)
  const [scope, setScope] = useState<RepoScopeSelection | null>(initialScope);
  const [scopeReloadKey, setScopeReloadKey] = useState(0);

  // DAST form state
  const [targetUrl, setTargetUrl] = useState(
    initialScope?.repository?.scanTargetBaseUrl || initialDastUrl || "",
  );
  const [ignoreSsl, setIgnoreSsl] = useState(
    Boolean(initialScope?.repository?.dastIgnoreSsl),
  );
  const [savingRepoUrl, setSavingRepoUrl] = useState(false);
  const [savedRepoFeedback, setSavedRepoFeedback] = useState<string | null>(
    null,
  );
  const [dastError, setDastError] = useState<string | null>(null);

  // Azure Code Search state
  const [azureQuery, setAzureQuery] = useState("ext:cs AllowAnonymous");

  if (!isOpen) return null;

  const handleScopeChange = (next: RepoScopeSelection) => {
    setScope(next);
    setSavedRepoFeedback(null);
    setDastError(null);

    if (next.repository?.scanTargetBaseUrl) {
      setTargetUrl(next.repository.scanTargetBaseUrl);
      setIgnoreSsl(Boolean(next.repository.dastIgnoreSsl));
    }
  };

  const handleSaveUrlOnly = async () => {
    if (!scope?.repositoryId || !targetUrl.trim() || savingRepoUrl) return;
    setDastError(null);
    setSavedRepoFeedback(null);
    setSavingRepoUrl(true);
    try {
      const res = await fetch(`/api/repositories/${scope.repositoryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scanTargetBaseUrl: targetUrl.trim(),
          dastIgnoreSsl: ignoreSsl,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Falha ao salvar URL no repositório.");
      }
      setSavedRepoFeedback(
        `URL salva em scanTargetBaseUrl de ${scope.repositoryName || "repositório"}`.trim(),
      );
      setScopeReloadKey((k) => k + 1);
    } catch (err) {
      setDastError(
        err instanceof Error ? err.message : "Erro ao salvar URL no repositório.",
      );
    } finally {
      setSavingRepoUrl(false);
    }
  };

  const handleLaunch = async () => {
    if (selectedType === "sast") {
      onClose();
      onSelectSast(scope);
      return;
    }

    if (selectedType === "azure-search-code") {
      onClose();
      onOpenAzureSearch(azureQuery.trim() || "ext:cs AllowAnonymous");
      return;
    }

    setDastError(null);
    if (!scope?.repositoryId) {
      setDastError("Selecione um Projeto e Repositório para associar o scan DAST.");
      return;
    }
    if (!targetUrl.trim()) {
      setDastError("Informe a URL alvo.");
      return;
    }

    try {
      await onRunDast({
        targetUrl: targetUrl.trim(),
        ignoreSsl,
        teamId: scope.teamId || null,
        projectId: scope.projectId || null,
        repositoryId: scope.repositoryId,
      });
      setTargetUrl("");
      setSavedRepoFeedback(null);
      onClose();
    } catch (err) {
      setDastError(
        err instanceof Error ? err.message : "Falha ao agendar scan DAST.",
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Novo Scan de Segurança"
        className="w-full max-w-2xl rounded-xl bg-elevated border border-default shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-default bg-surface">
          <div>
            <h2 className="text-base font-bold text-heading">
              Iniciar Novo Scan
            </h2>
            <p className="text-xs text-muted mt-0.5">
              Escolha o tipo de scanner que deseja executar
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-ghost p-1.5"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Seletor de tipo de scan */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {SCAN_TYPES.map((item) => {
              const Icon = item.icon;
              const active = selectedType === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedType(item.id)}
                  aria-pressed={active}
                  className={`flex flex-col items-start text-left p-4 rounded-lg border transition-all ${
                    active
                      ? "border-brand bg-brand/10 shadow-sm"
                      : "border-default bg-page hover:border-strong"
                  }`}
                >
                  <div className="flex items-center justify-between w-full mb-2">
                    <Icon
                      className={`w-5 h-5 ${
                        active ? "text-brand" : "text-muted"
                      }`}
                    />
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface border border-default text-muted">
                      {item.badge}
                    </span>
                  </div>
                  <span className="text-sm font-semibold text-heading">
                    {item.title}
                  </span>
                  <span className="text-[11px] text-muted mt-1 leading-snug">
                    {item.description}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Configuração específica por tipo */}
          {selectedType === "sast" && (
            <div className="space-y-4 rounded-lg border border-default bg-surface p-4">
              <div className="text-xs text-body flex items-start gap-3">
                <Code2 className="w-4 h-4 text-brand shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-heading">
                    Configuração de Escopo e Patterns SAST
                  </p>
                  <p className="text-muted mt-1">
                    Opcionalmente filtre por Time, Projeto ou Repositório abaixo
                    e clique em continuar para escolher o perfil ou conjunto de
                    regras no Azure Search Code.
                  </p>
                </div>
              </div>
              <RepoScopeSelector
                value={{
                  teamId: scope?.teamId,
                  projectId: scope?.projectId,
                  repositoryId: scope?.repositoryId,
                }}
                onChange={handleScopeChange}
                reloadKey={scopeReloadKey}
              />
            </div>
          )}

          {selectedType === "dast" && (
            <div className="space-y-4 rounded-lg border border-default bg-surface p-4">
              {dastError && (
                <div className="text-xs text-error bg-error-50 dark:bg-error-500/10 border border-error/30 rounded-lg px-3 py-2">
                  {dastError}
                </div>
              )}

              {savedRepoFeedback && (
                <div className="flex items-center gap-2 text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{savedRepoFeedback}</span>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-medium text-heading">
                    Repositório Associado (Time &gt; Projeto &gt; Repositório)
                    <span className="text-error ml-1">*</span>
                  </span>
                  {scope?.repository?.scanTargetBaseUrl ? (
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                      URL carregada do repositório
                    </span>
                  ) : (
                    <span className="text-[10px] font-medium text-muted">
                      Obrigatório
                    </span>
                  )}
                </div>
                <RepoScopeSelector
                  value={{
                    teamId: scope?.teamId,
                    projectId: scope?.projectId,
                    repositoryId: scope?.repositoryId,
                  }}
                  onChange={handleScopeChange}
                  showDastHint
                  repositoryPlaceholder="Selecione o repositório…"
                  reloadKey={scopeReloadKey}
                />
              </div>

              <div>
                <label
                  htmlFor="dast-target-url"
                  className="block text-xs font-medium text-heading mb-1"
                >
                  URL Alvo
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Globe className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="dast-target-url"
                      type="url"
                      value={targetUrl}
                      onChange={(e) => setTargetUrl(e.target.value)}
                      placeholder="https://app.exemplo.com"
                      className="w-full bg-page border border-default rounded-lg pl-9 pr-3 py-2 text-sm text-heading focus:outline-none focus:border-brand"
                    />
                  </div>
                  {scope?.repositoryId && targetUrl.trim() && (
                    <button
                      type="button"
                      onClick={handleSaveUrlOnly}
                      disabled={savingRepoUrl || submittingDast}
                      title="Salvar URL DAST em scanTargetBaseUrl do repositório sem iniciar scan"
                      className="btn-secondary inline-flex items-center gap-1.5 text-xs shrink-0 disabled:opacity-50"
                    >
                      {savingRepoUrl ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      Salvar no repo
                    </button>
                  )}
                </div>
              </div>

              <p className="text-[11px] text-muted">
                A URL é mantida como fonte única em{" "}
                <code className="font-mono">scanTargetBaseUrl</code> do
                repositório e o OWASP ZAP executará o scan completo (Spider,
                AJAX Spider, Análise Passiva e Active Scan).
              </p>

              <label className="flex items-center gap-2 text-xs text-body cursor-pointer">
                <input
                  type="checkbox"
                  checked={ignoreSsl}
                  onChange={(e) => setIgnoreSsl(e.target.checked)}
                  className="w-4 h-4 rounded border-default accent-brand"
                />
                <span>Ignorar erros de certificado SSL/TLS</span>
              </label>
            </div>
          )}

          {selectedType === "azure-search-code" && (
            <div className="space-y-3 rounded-lg border border-default bg-surface p-4">
              <label
                htmlFor="azure-initial-query"
                className="block text-xs font-medium text-heading"
              >
                Query inicial do Azure Code Search
              </label>
              <input
                id="azure-initial-query"
                type="text"
                value={azureQuery}
                onChange={(e) => setAzureQuery(e.target.value)}
                placeholder="ext:cs AllowAnonymous"
                className="w-full bg-page border border-default rounded-lg px-3 py-2 text-sm font-mono text-heading focus:outline-none focus:border-brand"
              />
              <p className="text-[11px] text-muted">
                Executa busca em tempo real utilizando a integração Azure DevOps
                configurada no tenant, com filtros por projeto, gerência e
                exportação para Excel/PDF.
              </p>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-default bg-surface">
          <button
            type="button"
            onClick={onClose}
            disabled={submittingDast}
            className="btn-secondary"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleLaunch}
            disabled={
              submittingDast ||
              (selectedType === "dast" &&
                (!targetUrl.trim() || !scope?.repositoryId))
            }
            className="btn-primary btn-lg disabled:opacity-50"
          >
            {submittingDast ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Play className="w-4 h-4" />
            )}
            {selectedType === "sast"
              ? "Configurar SAST…"
              : selectedType === "dast"
                ? submittingDast
                  ? "Agendando…"
                  : "Iniciar Scan DAST"
                : "Abrir Azure Code Search"}
          </button>
        </div>
      </div>
    </div>
  );
}
