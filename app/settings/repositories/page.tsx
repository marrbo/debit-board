"use client";

import { Suspense, useCallback, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  GitBranchPlus,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import PageHeader from "@/components/PageHeader/Header";
import { DataTable, type Column } from "@/components/DataTable";
import Loading from "@/components/Loading";
import RepositoryDastModal, {
  type RepositoryDastTarget,
} from "@/components/repositories/RepositoryDastModal";
import ScanProfileModal from "@/components/ScanProfileModal";
import type { RepoScopeSelection } from "@/components/scans/RepoScopeSelector";
import type { IRepository } from "@/types/IRepository";

interface RepositoryRow extends Omit<IRepository, "_id" | "project"> {
  _id: string;
  projectId: string;
  project?: { _id?: string; name?: string; teamId?: string | null };
  team?: { _id?: string; name?: string };
}

function RepositoriesContent() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const projectId = searchParams.get("projectId");
  const [searchQuery, setSearchQuery] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const [syncing, setSyncing] = useState(false);
  const [editingRepo, setEditingRepo] = useState<RepositoryDastTarget | null>(
    null,
  );
  const [runningDastRepoId, setRunningDastRepoId] = useState<string | null>(
    null,
  );
  const [sastScope, setSastScope] = useState<RepoScopeSelection | null>(null);
  const [isSastModalOpen, setSastModalOpen] = useState(false);
  const [runningSast, setRunningSast] = useState(false);

  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
    href?: string;
  } | null>(null);

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setBanner(null);
    try {
      const res = await fetch("/api/azure/sync", { method: "POST" });
      if (res.ok) {
        setBanner({
          type: "success",
          text: "Sincronização de repositórios concluída!",
        });
        setRefreshKey((k) => k + 1);
      } else {
        const err = await res.json().catch(() => ({}));
        setBanner({
          type: "error",
          text: `Erro na sincronização: ${err.error || "Erro desconhecido"}`,
        });
      }
    } catch {
      setBanner({
        type: "error",
        text: "Erro de rede ao sincronizar repositórios.",
      });
    } finally {
      setSyncing(false);
    }
  };

  const launchDastForRepo = useCallback(
    async (
      repoId: string,
      override?: { targetUrl: string; ignoreSsl: boolean },
    ) => {
      setRunningDastRepoId(repoId);
      setBanner(null);
      try {
        const res = await fetch("/api/dast/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            repositoryId: repoId,
            ...(override
              ? {
                  targetUrl: override.targetUrl,
                  ignoreSsl: override.ignoreSsl,
                  saveUrlToRepo: true,
                }
              : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Falha ao agendar scan DAST.");
        }
        setBanner({
          type: "success",
          text: `Scan DAST ${data.scanId || ""} agendado para ${data.repositoryName || "o repositório"}.`,
          href: "/scans?tab=dast",
        });
      } catch (err) {
        setBanner({
          type: "error",
          text:
            err instanceof Error ? err.message : "Falha ao agendar scan DAST.",
        });
        throw err;
      } finally {
        setRunningDastRepoId(null);
      }
    },
    [],
  );

  const handleOpenSastForRepo = useCallback((item: RepositoryRow) => {
    setSastScope({
      teamId: item.team?._id ? String(item.team._id) : "",
      teamName: item.team?.name ?? null,
      projectId: String(item.project?._id || item.projectId || ""),
      projectName: item.project?.name ?? null,
      repositoryId: item._id,
      repositoryName: item.name,
      repository: {
        _id: item._id,
        name: item.name,
        projectId: item.projectId,
        scanTargetBaseUrl: item.scanTargetBaseUrl,
        dastIgnoreSsl: item.dastIgnoreSsl,
        project: item.project,
        team: item.team,
      },
    });
    setSastModalOpen(true);
  }, []);

  const handleRunSast = useCallback(
    async (profileId: string | null, scope?: RepoScopeSelection | null) => {
      if (runningSast) return;
      setRunningSast(true);
      setSastModalOpen(false);
      setBanner(null);
      try {
        const res = await fetch("/api/sast/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            profileId,
            teamId: scope?.teamId || null,
            projectId: scope?.projectId || null,
            repositoryId: scope?.repositoryId || null,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Erro ao executar scanner SAST.");
        }
        setBanner({
          type: "success",
          text: `Scan SAST concluído${scope?.repositoryName ? ` para ${scope.repositoryName}` : ""}: ${data.totalOccurrences ?? 0} ocorrência(s).`,
          href: "/scans?tab=sast",
        });
      } catch (err) {
        setBanner({
          type: "error",
          text: err instanceof Error ? err.message : "Erro ao executar SAST.",
        });
      } finally {
        setRunningSast(false);
      }
    },
    [runningSast],
  );

  const columns: Column<RepositoryRow>[] = useMemo(
    () => [
      { key: "name", label: "Nome do Repositório", sortable: true },
      {
        key: "project",
        label: "Projeto / Time",
        sortKey: "project.name",
        sortable: true,
        render: (item) => (
          <div className="flex flex-col">
            <span className="text-sm text-heading">
              {item.project?.name || "Sem projeto"}
            </span>
            {item.team?.name && (
              <span className="text-[11px] text-muted">{item.team.name}</span>
            )}
          </div>
        ),
      },
      {
        key: "scanTargetBaseUrl",
        label: "URL Alvo DAST",
        sortable: true,
        render: (item) =>
          item.scanTargetBaseUrl ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setEditingRepo(item);
              }}
              className="inline-flex items-center gap-1.5 text-left font-mono text-xs text-brand hover:underline max-w-[260px]"
              title="Editar URL alvo (scanTargetBaseUrl) deste repositório"
            >
              <Globe className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{item.scanTargetBaseUrl}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setEditingRepo(item);
              }}
              className="inline-flex items-center gap-1 text-xs text-muted hover:text-heading border border-dashed border-default rounded-md px-2 py-1 transition-colors"
            >
              <Plus className="w-3 h-3" />
              Adicionar URL
            </button>
          ),
      },
      {
        key: "createdAt",
        label: "Criado em",
        sortable: true,
        width: "110px",
        className: "text-sm text-center text-heading dark:text-heading",
        render: (item) => new Date(item.createdAt).toLocaleDateString("pt-BR"),
      },
      {
        key: "actions",
        label: "Ações",
        sortable: false,
        width: "210px",
        exportable: false,
        render: (item) => {
          const isRunningThisDast = runningDastRepoId === item._id;
          return (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingRepo(item);
                }}
                title="Configurar URL DAST do repositório"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-default bg-surface hover:border-strong text-xs text-heading transition-colors"
              >
                <Globe className="w-3.5 h-3.5 text-muted" />
                URL
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (item.scanTargetBaseUrl) {
                    void launchDastForRepo(item._id).catch(() => {});
                  } else {
                    setEditingRepo(item);
                  }
                }}
                disabled={isRunningThisDast}
                title={
                  item.scanTargetBaseUrl
                    ? `Executar scan DAST em ${item.scanTargetBaseUrl}`
                    : "Configurar URL e iniciar DAST"
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-purple-500/40 bg-purple-500/10 hover:bg-purple-500/20 text-xs text-purple-400 font-medium transition-colors disabled:opacity-50"
              >
                {isRunningThisDast ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldAlert className="w-3.5 h-3.5" />
                )}
                DAST
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenSastForRepo(item);
                }}
                disabled={runningSast}
                title={`Executar scan SAST no repositório ${item.name}`}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-xs text-blue-400 font-medium transition-colors disabled:opacity-50"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                SAST
              </button>
            </div>
          );
        },
      },
    ],
    [handleOpenSastForRepo, launchDastForRepo, runningDastRepoId, runningSast],
  );

  if (status === "loading") return <Loading />;

  if (!session) {
    router.push("/login");
    return null;
  }

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title={projectId ? "Repositórios do Projeto" : "Repositórios do Tenant"}
        icon={<GitBranchPlus className="w-10 h-10 text-brand" />}
        subtitle={
          projectId
            ? "Associe URLs DAST e execute scans DAST ou SAST diretamente nos repositórios do projeto."
            : "Configure a URL DAST de cada repositório e dispare scans DAST/SAST integrados."
        }
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSync}
              disabled={syncing}
              className="flex items-center gap-2 btn-primary group"
            >
              {syncing ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Sincronizando...
                </>
              ) : (
                <>
                  <RefreshCw className="w-4 h-4 group-hover:animate-[spin_0.5s_linear_1]" />{" "}
                  Sincronizar
                </>
              )}
            </button>
            {projectId && (
              <Link
                href="/settings/projects"
                className="flex items-center gap-2 bg-page dark:bg-surface border border-default dark:border-strong text-heading dark:text-heading hover:bg-apple-tertiary-light/10 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors"
              >
                <ArrowLeft className="w-4 h-4" /> Voltar para Projetos
              </Link>
            )}
          </div>
        }
        search={{
          type: "advanced",
          onSearch: setSearchQuery,
          userSub: session?.user?.sub?.toString() || session?.user?.sub,
          placeholder: "Buscar repositórios (ex: name:repo-backend)",
          context: "repositories",
        }}
      />

      {banner && (
        <div
          className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs ${
            banner.type === "success"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
              : "border-error/30 bg-error-50 dark:bg-error-500/10 text-error"
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          {banner.href && (
            <Link
              href={banner.href}
              className="font-semibold underline hover:opacity-80 shrink-0"
            >
              Acompanhar em Scans →
            </Link>
          )}
        </div>
      )}

      <DataTable
        endpoint="/api/repositories"
        columns={columns as any}
        defaultSort={{ field: "name", order: "asc" }}
        defaultLimit={8}
        pdfTitle="Repositórios"
        searchDbqlId={searchQuery}
        projectId={projectId || undefined}
        refreshKey={refreshKey}
      />

      <RepositoryDastModal
        key={`repo-dast-${editingRepo?._id || "closed"}`}
        repository={editingRepo}
        onClose={() => setEditingRepo(null)}
        onSaved={(repo, savedUrl) => {
          setRefreshKey((k) => k + 1);
          setBanner({
            type: "success",
            text: `URL DAST salva em ${repo.name}: ${savedUrl}`,
          });
        }}
        onRunDast={launchDastForRepo}
      />

      <ScanProfileModal
        key={`repo-sast-${isSastModalOpen ? sastScope?.repositoryId || "open" : "closed"}`}
        isOpen={isSastModalOpen}
        initialScope={sastScope}
        onClose={() => setSastModalOpen(false)}
        onRun={handleRunSast}
        running={runningSast}
      />
    </div>
  );
}

export default function RepositoriesPage() {
  return (
    <Suspense
      fallback={
        <div className="py-12 text-center text-muted dark:text-muted">
          Carregando página de repositórios...
        </div>
      }
    >
      <RepositoriesContent />
    </Suspense>
  );
}
