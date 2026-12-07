// app/scans/page.tsx
"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Layers,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  SearchCode,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import PageHeader from "@/components/PageHeader/Header";
import HeaderActions from "@/components/PageHeader/HeaderActions";
import { DataTable, type Column } from "@/components/DataTable";
import Loading from "@/components/Loading";
import RiskBadge from "@/components/RiskBadge";
import ScanProfileModal from "@/components/ScanProfileModal";
import SASTScanDrawer, {
  type SASTRerunPayload,
} from "@/components/SASTScanDrawer";
import DASTScanDrawer, {
  type DastScanJob,
} from "@/components/dast/DASTScanDrawer";
import AzureCodeSearchPanel from "@/components/scans/AzureCodeSearchPanel";
import NewScanModal, {
  type DastRunPayload,
  type UnifiedScanType,
} from "@/components/scans/NewScanModal";
import RepoScopeSelector, {
  type RepoScopeSelection,
} from "@/components/scans/RepoScopeSelector";
import type { RiskBand } from "@/lib/risk";
import {
  ORIGIN_LABEL,
  ORIGIN_STYLE,
  STATUS_CLASS,
  STATUS_LABEL,
  formatDate,
  formatDuration,
  type ScanOrigin,
  type ScanStatus,
} from "@/lib/sast";

type ScanTab = "all" | "sast" | "dast" | "azure-search-code";

interface ScanProgress {
  completed: number;
  total: number;
  stage?: string;
  message?: string;
}

type ScanRow = {
  _id: string;
  scanId?: string;
  type: "sast" | "dast" | "sca" | "container";
  origin: ScanOrigin;
  scanDate: string;
  completedAt?: string;
  status: ScanStatus;
  totalOccurrences: number;
  patternCount: number;
  failedPatterns: number;
  riskScore?: number;
  riskBand?: RiskBand;
  profileName?: string | null;
  rerunOfScanId?: string | null;
  teamId?: string | null;
  teamName?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  repositoryId?: string | null;
  repositoryName?: string | null;
  durationMs?: number | null;
  targetUrl?: string;
  errorMessage?: string;
  progress?: ScanProgress;
};

interface ActiveScanSummary {
  _id: string;
  scanId?: string;
  type: string;
  origin: ScanOrigin;
  status: ScanStatus;
  targetUrl?: string;
  profileName?: string | null;
  projectName?: string | null;
  repositoryName?: string | null;
  scanDate: string;
  progress?: ScanProgress;
}

const TYPE_LABEL: Record<string, string> = {
  sast: "SAST",
  dast: "DAST",
  sca: "SCA",
  container: "Container",
};

const TYPE_STYLE: Record<string, string> = {
  sast: "border-blue-500/40 text-blue-400 bg-blue-500/10",
  dast: "border-purple-500/40 text-purple-400 bg-purple-500/10",
  sca: "border-emerald-500/40 text-emerald-400 bg-emerald-500/10",
  container: "border-amber-500/40 text-amber-400 bg-amber-500/10",
};

const VALID_TABS = new Set<ScanTab>([
  "all",
  "sast",
  "dast",
  "azure-search-code",
]);

function normalizeTab(raw: string | null): ScanTab {
  if (raw && VALID_TABS.has(raw as ScanTab)) return raw as ScanTab;
  return "all";
}

function computeProgressPct(progress?: ScanProgress): number | null {
  if (!progress || !progress.total || progress.total <= 0) return null;
  return Math.min(100, Math.round((progress.completed / progress.total) * 100));
}

const columns: Column<ScanRow>[] = [
  {
    key: "scanId",
    label: "ID",
    sortable: true,
    minWidth: "165px",
    render: (item) => (
      <span className="font-mono text-[11px] text-brand" title={item._id}>
        {item.scanId ?? "não migrado"}
      </span>
    ),
  },
  {
    key: "type",
    label: "Tipo",
    sortable: true,
    minWidth: "90px",
    render: (item) => (
      <span
        className={`text-[10px] font-medium uppercase px-1.5 py-0.5 rounded border ${TYPE_STYLE[item.type] ?? "border-default text-muted"}`}
      >
        {TYPE_LABEL[item.type] ?? item.type}
      </span>
    ),
  },
  {
    key: "origin",
    label: "Origem",
    sortable: true,
    minWidth: "135px",
    render: (item) => (
      <span
        className={`text-[10px] font-medium uppercase px-1.5 py-0.5 rounded border ${ORIGIN_STYLE[item.origin] ?? "border-default text-muted"}`}
      >
        {ORIGIN_LABEL[item.origin] ?? item.origin}
      </span>
    ),
  },
  {
    key: "profileName",
    label: "Alvo / Perfil",
    sortable: false,
    minWidth: "200px",
    render: (item) => {
      const scopeLabel = [item.projectName, item.repositoryName]
        .filter(Boolean)
        .join(" / ");

      if (item.type === "dast") {
        return (
          <div className="flex flex-col gap-0.5 max-w-[260px]">
            <span
              className="font-mono text-xs text-heading truncate"
              title={item.targetUrl}
            >
              {item.targetUrl || "—"}
            </span>
            {scopeLabel ? (
              <span
                className="text-[11px] font-mono text-muted truncate"
                title={
                  [item.teamName, item.projectName, item.repositoryName]
                    .filter(Boolean)
                    .join(" / ")
                }
              >
                {scopeLabel}
              </span>
            ) : (
              <span className="text-[10px] font-medium text-amber-400">
                Sem repositório associado
              </span>
            )}
          </div>
        );
      }
      if (item.rerunOfScanId) {
        return (
          <div className="flex flex-col gap-0.5">
            <span className="text-[10px] font-medium uppercase px-1.5 py-0.5 rounded border border-blue-500/40 text-blue-400 bg-blue-500/10 w-fit">
              Re-run
            </span>
            {scopeLabel && (
              <span className="text-[11px] font-mono text-muted truncate max-w-[240px]">
                {scopeLabel}
              </span>
            )}
          </div>
        );
      }
      if (item.profileName) {
        return (
          <div className="flex flex-col gap-0.5 max-w-[240px]">
            <span className="text-xs text-heading truncate" title={item.profileName}>
              {item.profileName}
            </span>
            {scopeLabel && (
              <span className="text-[11px] font-mono text-muted truncate">
                {scopeLabel}
              </span>
            )}
          </div>
        );
      }
      return (
        <div className="flex flex-col gap-0.5 max-w-[240px]">
          <span className="text-xs text-muted italic">Default</span>
          {scopeLabel && (
            <span className="text-[11px] font-mono text-muted truncate">
              {scopeLabel}
            </span>
          )}
        </div>
      );
    },
  },
  {
    key: "scanDate",
    label: "Data",
    sortable: true,
    minWidth: "155px",
    render: (item) => (item.scanDate ? formatDate(item.scanDate) : "—"),
  },
  {
    key: "status",
    label: "Status",
    sortable: true,
    align: "center",
    minWidth: "150px",
    render: (item) => {
      const pct = computeProgressPct(item.progress);

      if (item.status === "running") {
        return (
          <div
            className="inline-flex flex-col items-center gap-1 min-w-[110px]"
            title={item.progress?.message || "Executando"}
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-xs text-blue-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Executando{pct !== null ? ` · ${pct}%` : ""}
            </span>
            {pct !== null && (
              <div className="w-full h-1 rounded-full bg-sunken overflow-hidden">
                <div
                  className="h-full bg-brand transition-all duration-300"
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </div>
        );
      }

      if (item.status === "pending") {
        return (
          <div
            className="inline-flex flex-col items-center gap-0.5"
            title={item.progress?.message || "Na fila"}
          >
            <span className="font-medium text-xs text-amber-400">
              {STATUS_LABEL.pending}
            </span>
            {item.progress?.message && (
              <span className="text-[10px] text-muted truncate max-w-[140px]">
                {item.progress.message}
              </span>
            )}
          </div>
        );
      }

      if (item.status === "failed") {
        return (
          <div
            className="inline-flex flex-col items-center gap-0.5"
            title={item.errorMessage || "Falha na execução"}
          >
            <span className="inline-flex items-center gap-1 font-medium text-xs text-red-400">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {STATUS_LABEL.failed}
            </span>
            {item.errorMessage && (
              <span className="text-[10px] text-red-400/80 truncate max-w-[150px]">
                {item.errorMessage}
              </span>
            )}
          </div>
        );
      }

      return (
        <span
          className={`font-medium text-xs ${STATUS_CLASS[item.status] ?? "text-muted"}`}
        >
          {STATUS_LABEL[item.status] ?? item.status}
        </span>
      );
    },
  },
  {
    key: "riskScore",
    label: "Risco",
    sortable: true,
    align: "center",
    minWidth: "100px",
    render: (item) =>
      item.type === "sast" && typeof item.riskScore === "number" ? (
        <RiskBadge score={item.riskScore} />
      ) : (
        <span className="text-muted">—</span>
      ),
  },
  {
    key: "totalOccurrences",
    label: "Ocorrências",
    sortable: true,
    align: "right",
    minWidth: "110px",
    render: (item) => (
      <span className="tabular-nums">{item.totalOccurrences || 0}</span>
    ),
  },
  {
    key: "durationMs",
    label: "Duração",
    sortable: true,
    align: "right",
    minWidth: "95px",
    render: (item) => (
      <span className="tabular-nums text-muted text-xs">
        {formatDuration(item.durationMs)}
      </span>
    ),
  },
];

type SastRunPayload =
  | SASTRerunPayload
  | {
      profileId: string | null;
      teamId?: string | null;
      projectId?: string | null;
      repositoryId?: string | null;
    };

function ScansContent() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();

  const activeTab = normalizeTab(searchParams.get("tab"));
  const [azureQuery, setAzureQuery] = useState("ext:cs AllowAnonymous");

  const [refreshKey, setRefreshKey] = useState(0);
  const [silentRefreshKey, setSilentRefreshKey] = useState(0);
  const [hasActiveScans, setHasActiveScans] = useState(false);
  const [activeScans, setActiveScans] = useState<ActiveScanSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Modais & Drawers
  const [isNewScanOpen, setNewScanOpen] = useState(false);
  const [modalOverrideType, setModalOverrideType] =
    useState<UnifiedScanType | null>(null);
  const [modalInitialDastUrl, setModalInitialDastUrl] = useState<string | null>(
    null,
  );
  const [isSastModalOpen, setSastModalOpen] = useState(false);
  const [sastInitialScope, setSastInitialScope] =
    useState<RepoScopeSelection | null>(null);
  const [scanningSast, setScanningSast] = useState(false);
  const [submittingDast, setSubmittingDast] = useState(false);

  // Reconciliação de scans/observações DAST inconsistentes (legados sem repo/projeto real)
  const [inconsistentDastCount, setInconsistentDastCount] = useState(0);
  const [orphanObsCount, setOrphanObsCount] = useState(0);
  const [reconcileScope, setReconcileScope] =
    useState<RepoScopeSelection | null>(null);
  const [reconciling, setReconciling] = useState(false);

  const [selectedSastId, setSelectedSastId] = useState<string | null>(null);
  const [selectedDastId, setSelectedDastId] = useState<string | null>(null);

  const scanningSastRef = useRef(false);
  const submittingDastRef = useRef(false);

  const handleTabChange = useCallback(
    (tab: ScanTab) => {
      const params = new URLSearchParams(searchParams.toString());
      if (tab === "all") params.delete("tab");
      else params.set("tab", tab);
      const qs = params.toString();
      router.replace(qs ? `/scans?${qs}` : "/scans", { scroll: false });
    },
    [router, searchParams],
  );

  const handleDataLoaded = useCallback((json: any) => {
    const list = Array.isArray(json?.activeScans)
      ? (json.activeScans as ActiveScanSummary[])
      : [];
    setActiveScans(list);
    setHasActiveScans(Boolean(json?.hasActive) || list.length > 0);
    setInconsistentDastCount(Number(json?.inconsistentDastScanCount ?? 0));
    setOrphanObsCount(Number(json?.orphanDastObservationCount ?? 0));
  }, []);

  // Polling silencioso contínuo enquanto houver scans pendentes/executando
  useEffect(() => {
    if (status !== "authenticated" || activeTab === "azure-search-code") return;
    if (!hasActiveScans && !scanningSast && !submittingDast) return;

    const timer = setTimeout(() => {
      setSilentRefreshKey((prev) => prev + 1);
    }, 2500);

    return () => clearTimeout(timer);
  }, [
    status,
    activeTab,
    hasActiveScans,
    scanningSast,
    submittingDast,
    silentRefreshKey,
    refreshKey,
  ]);

  const runSastScan = useCallback(
    async (
      payload: SastRunPayload & {
        scanMode?: "debit-board" | "ai-sast";
        patternIds?: string[];
      },
    ) => {
      if (scanningSastRef.current) return;
      scanningSastRef.current = true;
      setScanningSast(true);
      setError(null);
      setSastModalOpen(false);
      setSelectedSastId(null);

      // Atualiza o grid logo após o servidor gravar o scan em `status: "running"`
      const earlyRefresh = setTimeout(() => {
        setSilentRefreshKey((prev) => prev + 1);
      }, 350);

      try {
        const endpoint =
          payload.scanMode === "ai-sast"
            ? "/api/sast/ai-scan"
            : "/api/sast/run";
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          let errMsg = "Erro ao executar scanner SAST";
          try {
            const data = await res.json();
            errMsg = data.error || errMsg;
          } catch {}
          throw new Error(errMsg);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Erro desconhecido");
      } finally {
        clearTimeout(earlyRefresh);
        scanningSastRef.current = false;
        setScanningSast(false);
        setRefreshKey((prev) => prev + 1);
      }
    },
    [],
  );

  const handleRunDast = useCallback(async (payload: DastRunPayload) => {
    if (submittingDastRef.current) return;
    submittingDastRef.current = true;
    setSubmittingDast(true);
    setError(null);
    try {
      const res = await fetch("/api/dast/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Falha ao agendar scan DAST.");
      }
      setHasActiveScans(true);
      setRefreshKey((prev) => prev + 1);
    } finally {
      submittingDastRef.current = false;
      setSubmittingDast(false);
    }
  }, []);

  const handleRerunDast = useCallback(
    async (scan: DastScanJob) => {
      setSelectedDastId(null);
      if (!scan.repositoryId) {
        setModalOverrideType("dast");
        setModalInitialDastUrl(scan.targetUrl || null);
        setNewScanOpen(true);
        return;
      }
      try {
        await handleRunDast({
          targetUrl: scan.targetUrl,
          ignoreSsl: Boolean(scan.ignoreSsl),
          teamId: scan.teamId ?? null,
          projectId: scan.projectId ?? null,
          repositoryId: scan.repositoryId,
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Falha ao re-executar scan DAST.",
        );
      }
    },
    [handleRunDast],
  );

  const handleReconcileDast = useCallback(
    async (action: "assign" | "cleanup") => {
      if (reconciling) return;
      if (action === "assign" && !reconcileScope?.repositoryId) {
        setError("Selecione um Repositório para associar os scans DAST antigos.");
        return;
      }
      setReconciling(true);
      setError(null);
      try {
        const res = await fetch("/api/dast/reconcile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            action === "assign"
              ? {
                  action: "assign",
                  teamId: reconcileScope?.teamId || null,
                  projectId: reconcileScope?.projectId || null,
                  repositoryId: reconcileScope?.repositoryId,
                }
              : { action: "cleanup" },
          ),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Falha ao reconciliar scans DAST.");
        }
        setReconcileScope(null);
        setRefreshKey((prev) => prev + 1);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Erro ao corrigir registros DAST inconsistentes.",
        );
      } finally {
        setReconciling(false);
      }
    },
    [reconciling, reconcileScope],
  );

  if (status === "loading") return <Loading />;
  if (!session) {
    router.push("/login");
    return null;
  }

  const initialModalType: UnifiedScanType =
    activeTab === "dast"
      ? "dast"
      : activeTab === "azure-search-code"
        ? "azure-search-code"
        : "sast";

  const listEndpoint =
    activeTab === "sast" || activeTab === "dast"
      ? `/api/scans?type=${activeTab}`
      : "/api/scans";

  return (
    <div className="w-full space-y-4 p-8">
      <PageHeader
        search={undefined}
        actions={
          <div className="flex items-center gap-1">
            <HeaderActions
              onClick={() => {
                setModalOverrideType(null);
                setModalInitialDastUrl(null);
                setNewScanOpen(true);
              }}
              disabled={scanningSast || submittingDast}
              tooltip={
                scanningSast || submittingDast ? "Executando..." : "Novo Scan"
              }
              aria-label="Novo Scan"
              color="success"
              badge={
                scanningSast || submittingDast || hasActiveScans ? (
                  <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-brand animate-pulse" />
                ) : null
              }
            >
              <Play />
            </HeaderActions>

            {activeTab !== "azure-search-code" && (
              <HeaderActions
                onClick={() => setRefreshKey((prev) => prev + 1)}
                tooltip="Atualizar"
                color="info"
              >
                <RefreshCw />
              </HeaderActions>
            )}
          </div>
        }
      />

      {/* Navegação unificada de Scans */}
      <nav
        aria-label="Tipos de Scan"
        className="flex flex-wrap items-center gap-1 border-b border-default -mt-2"
      >
        {[
          { id: "all" as const, label: "Todos", icon: Layers },
          { id: "sast" as const, label: "SAST", icon: ShieldCheck },
          { id: "dast" as const, label: "DAST", icon: ShieldAlert },
          {
            id: "azure-search-code" as const,
            label: "Azure Code Search",
            icon: SearchCode,
          },
        ].map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => handleTabChange(id)}
              aria-current={active ? "page" : undefined}
              className={`relative inline-flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors min-h-[44px] ${
                active ? "text-brand" : "text-muted hover:text-heading"
              }`}
            >
              <Icon className="w-4 h-4" />
              {label}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-2 -bottom-px h-0.5 bg-brand rounded-full"
                />
              )}
            </button>
          );
        })}

        <Link
          href="/sast/timeline"
          className="relative inline-flex items-center gap-2 px-4 py-3 text-sm font-medium text-muted hover:text-heading transition-colors min-h-[44px] ml-auto"
        >
          <Activity className="w-4 h-4" />
          Timeline SAST
        </Link>
      </nav>

      {error && (
        <div className="flex items-start gap-2 bg-error-50 dark:bg-error-500/10 border border-error/30 rounded-lg p-3 text-error text-sm">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {activeTab !== "azure-search-code" &&
        (inconsistentDastCount > 0 || orphanObsCount > 0) && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-start gap-2 text-amber-300">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  <p className="font-semibold">
                    Registros DAST legados sem Projeto/Repositório real detectados
                  </p>
                  <p className="text-amber-200/80 mt-0.5">
                    {inconsistentDastCount} scan(s) DAST sem repositório válido
                    {orphanObsCount > 0
                      ? ` e ${orphanObsCount} observação(ões) com projeto/repositório fictício`
                      : ""}
                    . Associe a um repositório existente ou limpe estes registros.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleReconcileDast("cleanup")}
                disabled={reconciling}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-300 font-medium transition-colors disabled:opacity-50"
              >
                {reconciling ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                Limpar inconsistentes
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto] gap-3 items-end">
              <RepoScopeSelector
                value={{
                  teamId: reconcileScope?.teamId,
                  projectId: reconcileScope?.projectId,
                  repositoryId: reconcileScope?.repositoryId,
                }}
                onChange={setReconcileScope}
                disabled={reconciling}
                repositoryPlaceholder="Escolha o repositório para associar…"
              />
              <button
                type="button"
                onClick={() => void handleReconcileDast("assign")}
                disabled={reconciling || !reconcileScope?.repositoryId}
                className="btn-primary inline-flex items-center gap-1.5 disabled:opacity-50 h-[34px]"
              >
                {reconciling ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Link2 className="w-3.5 h-3.5" />
                )}
                Associar todos ao repositório
              </button>
            </div>
          </div>
        )}

      {/* Barra de progresso ao vivo para scans ativos */}
      {activeTab !== "azure-search-code" &&
        (activeScans.length > 0 || scanningSast) && (
          <div className="rounded-lg border border-brand/30 bg-brand/5 px-4 py-3 space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-heading">
              <span className="inline-flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-brand" />
                {activeScans.length > 0
                  ? `${activeScans.length} scan${activeScans.length === 1 ? "" : "s"} em andamento`
                  : "Iniciando execução do scan..."}
              </span>
              <span className="text-[11px] text-muted">
                Atualização automática ativa
              </span>
            </div>

            {activeScans.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {activeScans.map((s) => {
                  const pct = computeProgressPct(s.progress);
                  return (
                    <div
                      key={s._id}
                      className="rounded-md border border-default bg-elevated px-3 py-2 text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-brand truncate">
                          {s.scanId || s._id}
                        </span>
                        <span className="text-[10px] uppercase font-medium text-muted">
                          {TYPE_LABEL[s.type] ?? s.type} ·{" "}
                          {STATUS_LABEL[s.status] ?? s.status}
                          {pct !== null ? ` (${pct}%)` : ""}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                        <span className="truncate">
                          {s.targetUrl || s.profileName || "Default"}
                          {s.repositoryName
                            ? ` · ${s.projectName ? `${s.projectName}/` : ""}${s.repositoryName}`
                            : ""}
                        </span>
                        {s.progress?.message && (
                          <span className="truncate text-body">
                            {s.progress.message}
                          </span>
                        )}
                      </div>
                      {pct !== null && (
                        <div className="w-full h-1.5 rounded-full bg-sunken overflow-hidden">
                          <div
                            className="h-full bg-brand transition-all duration-300"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

      {activeTab === "azure-search-code" ? (
        <AzureCodeSearchPanel
          key={azureQuery}
          initialQuery={azureQuery}
          azureSettings={session.user?.azureSettings}
        />
      ) : (
        <div className="overflow-x-auto">
          <DataTable
            key={activeTab}
            endpoint={listEndpoint}
            columns={columns as any}
            defaultSort={{ field: "scanDate", order: "desc" }}
            defaultLimit={10}
            refreshKey={refreshKey}
            silentRefreshKey={silentRefreshKey}
            onDataLoaded={handleDataLoaded}
            selectable={false}
            onRowClick={(item: ScanRow) => {
              const id = item._id.toString();
              if (item.type === "dast") {
                setSelectedSastId(null);
                setSelectedDastId(id);
              } else {
                setSelectedDastId(null);
                setSelectedSastId(id);
              }
            }}
          />
        </div>
      )}

      <NewScanModal
        key={`new-scan-${modalOverrideType ?? initialModalType}-${modalInitialDastUrl ?? ""}-${isNewScanOpen ? "open" : "closed"}`}
        isOpen={isNewScanOpen}
        initialType={modalOverrideType ?? initialModalType}
        initialDastUrl={modalInitialDastUrl}
        onClose={() => {
          setNewScanOpen(false);
          setModalOverrideType(null);
          setModalInitialDastUrl(null);
        }}
        onSelectSast={(scope) => {
          setSastInitialScope(scope ?? null);
          setSastModalOpen(true);
        }}
        onRunDast={handleRunDast}
        onOpenAzureSearch={(q) => {
          setAzureQuery(q);
          handleTabChange("azure-search-code");
        }}
        submittingDast={submittingDast}
      />

      <ScanProfileModal
        key={`scan-profile-${isSastModalOpen ? sastInitialScope?.repositoryId || "open" : "closed"}`}
        isOpen={isSastModalOpen}
        initialScope={sastInitialScope}
        onClose={() => setSastModalOpen(false)}
        onRun={(profileId, scope, scanMode, patternIds) =>
          runSastScan({
            profileId,
            teamId: scope?.teamId || null,
            projectId: scope?.projectId || null,
            repositoryId: scope?.repositoryId || null,
            scanMode,
            patternIds,
          })
        }
        running={scanningSast}
      />

      <SASTScanDrawer
        scanId={selectedSastId}
        onClose={() => setSelectedSastId(null)}
        onRerun={(payload) => runSastScan(payload)}
        rerunning={scanningSast}
      />

      <DASTScanDrawer
        scanId={selectedDastId}
        onClose={() => setSelectedDastId(null)}
        onRerun={handleRerunDast}
        rerunning={submittingDast}
      />
    </div>
  );
}

export default function ScansPage() {
  return (
    <Suspense
      fallback={
        <div className="py-12 text-center text-muted">
          Carregando central de scans...
        </div>
      }
    >
      <ScansContent />
    </Suspense>
  );
}
