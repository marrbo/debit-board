"use client";

import { useEffect, useState } from "react";
import {
  RotateCcw,
  ShieldAlert,
  CheckCircle2,
  XCircle,
  Loader2,
  Calendar,
} from "lucide-react";
import Drawer from "@/components/Drawer";

export interface DastScanJob {
  _id: string;
  targetUrl: string;
  ignoreSsl: boolean;
  status: "pending" | "running" | "completed" | "failed";
  createdAt: string;
  teamId?: string | null;
  teamName?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  repositoryId?: string | null;
  repositoryName?: string | null;
  findings?: any[];
  error?: string;
  errorMessage?: string;
  progress?: {
    completed: number;
    total: number;
    stage?: string;
    message?: string;
  };
}

interface DASTScanDrawerProps {
  scanId: string | null;
  onClose: () => void;
  onRerun: (scan: DastScanJob) => void;
  rerunning: boolean;
}

export default function DASTScanDrawer({
  scanId,
  onClose,
  onRerun,
  rerunning,
}: DASTScanDrawerProps) {
  const [loadedScan, setLoadedScan] = useState<DastScanJob | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<"overview" | "findings">(
    "overview",
  );

  useEffect(() => {
    if (!scanId) return;

    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setActiveTab("overview");
      try {
        const res = await fetch(`/api/dast/scans/${scanId}`);
        const json = await res.json();
        if (!cancelled) setLoadedScan(json);
      } catch (err) {
        console.error(err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [scanId]);

  const scan = scanId && loadedScan?._id === scanId ? loadedScan : null;
  const isOpen = Boolean(scanId);

  // Auto-refresh enquanto o scan DAST aberto estiver na fila ou executando
  useEffect(() => {
    if (!scanId || !scan) return;
    if (scan.status !== "pending" && scan.status !== "running") return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/dast/scans/${scanId}`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const json = await res.json();
        if (!cancelled) setLoadedScan(json);
      } catch {
        // ignora erro transitório
      }
    }, 2500);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [scanId, scan]);

  return (
    <Drawer
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="3xl"
      title={scan ? scan.targetUrl : "Carregando..."}
      subtitle={
        scan
          ? `${new Date(scan.createdAt).toLocaleString("pt-BR")} • OWASP ZAP${scan.repositoryName ? ` • ${scan.repositoryName}` : ""}`
          : "Buscando detalhes..."
      }
      headerActions={
        scan && (
          <button
            type="button"
            onClick={() => onRerun(scan)}
            disabled={
              rerunning ||
              scan.status === "pending" ||
              scan.status === "running"
            }
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-brand text-white rounded-md hover:bg-brand/90 disabled:opacity-50 transition-colors"
          >
            {rerunning ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RotateCcw className="w-3.5 h-3.5" />
            )}
            Re-executar
          </button>
        )
      }
    >
      {loading || !scan ? (
        <div className="flex items-center justify-center h-64">
          <Loader2 className="w-8 h-8 animate-spin text-brand" />
        </div>
      ) : (
        <div className="flex flex-col h-full">
          {/* Status Bar */}
          <div className="px-8 py-4 border-b border-gray-800 bg-[#161b22] flex items-center justify-between">
            <div className="flex items-center gap-6 text-sm">
              <div className="flex items-center gap-2">
                <span className="text-gray-500">Status:</span>
                {scan.status === "completed" && (
                  <span className="flex items-center gap-1 text-emerald-400 font-medium">
                    <CheckCircle2 className="w-4 h-4" /> Concluído
                  </span>
                )}
                {scan.status === "failed" && (
                  <span className="flex items-center gap-1 text-red-500 font-medium">
                    <XCircle className="w-4 h-4" /> Falhou
                  </span>
                )}
                {scan.status === "running" && (
                  <span className="flex items-center gap-1 text-blue-400 font-medium">
                    <Loader2 className="w-4 h-4 animate-spin" /> Executando
                  </span>
                )}
                {scan.status === "pending" && (
                  <span className="flex items-center gap-1 text-yellow-500 font-medium">
                    <Calendar className="w-4 h-4" /> Na fila
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-gray-500">SSL:</span>
                <span className="text-gray-300">
                  {scan.ignoreSsl ? "Ignorado" : "Validado"}
                </span>
              </div>
            </div>
          </div>

          {(scan.status === "pending" || scan.status === "running") &&
            scan.progress && (
              <div className="px-8 py-3 border-b border-gray-800 bg-brand/5 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-gray-300">
                  <span>
                    {scan.progress.message || "Executando scan DAST..."}
                  </span>
                  {scan.progress.total > 0 && (
                    <span className="font-mono text-brand">
                      {Math.min(
                        100,
                        Math.round(
                          (scan.progress.completed / scan.progress.total) * 100,
                        ),
                      )}
                      %
                    </span>
                  )}
                </div>
                {scan.progress.total > 0 && (
                  <div className="w-full h-1.5 rounded-full bg-gray-800 overflow-hidden">
                    <div
                      className="h-full bg-brand transition-all duration-300"
                      style={{
                        width: `${Math.min(100, Math.round((scan.progress.completed / scan.progress.total) * 100))}%`,
                      }}
                    />
                  </div>
                )}
              </div>
            )}

          {scan.status === "failed" && (scan.error || scan.errorMessage) && (
            <div className="mx-8 mt-4 rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-300">
              <div className="font-semibold text-red-400 mb-1 flex items-center gap-1.5">
                <XCircle className="w-4 h-4 shrink-0" />
                Motivo da falha
              </div>
              <p className="font-mono whitespace-pre-wrap break-words leading-relaxed select-text">
                {scan.error || scan.errorMessage}
              </p>
            </div>
          )}

          {/* Tabs */}
          <div className="flex border-b border-gray-800 px-8">
            <button
              onClick={() => setActiveTab("overview")}
              className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors ${activeTab === "overview" ? "border-brand text-brand" : "border-transparent text-gray-400 hover:text-gray-200"}`}
            >
              Overview
            </button>
            <button
              onClick={() => setActiveTab("findings")}
              className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 ${activeTab === "findings" ? "border-brand text-brand" : "border-transparent text-gray-400 hover:text-gray-200"}`}
            >
              <ShieldAlert className="w-4 h-4" /> Achados (
              {scan.findings?.length ?? 0})
            </button>
          </div>

          {/* Content */}
          <div className="flex-1 p-8 overflow-y-auto space-y-6">
            {activeTab === "overview" ? (
              <div className="space-y-4">
                <h4 className="text-xs font-semibold uppercase text-gray-500 mb-3">
                  Informações do Alvo
                </h4>
                <div className="grid grid-cols-2 gap-4">
                  <div className="bg-[#161b22] border border-gray-800 rounded-lg p-4">
                    <span className="text-[10px] uppercase text-gray-500">
                      URL Alvo
                    </span>
                    <p className="text-sm text-white font-mono mt-1 break-all">
                      {scan.targetUrl}
                    </p>
                  </div>
                  <div className="bg-[#161b22] border border-gray-800 rounded-lg p-4">
                    <span className="text-[10px] uppercase text-gray-500">
                      Motor DAST
                    </span>
                    <p className="text-sm text-white mt-1">
                      OWASP ZAP · Scan Completo
                    </p>
                  </div>
                  <div className="col-span-2 bg-[#161b22] border border-gray-800 rounded-lg p-4">
                    <span className="text-[10px] uppercase text-gray-500">
                      Repositório Associado (Time &gt; Projeto &gt; Repositório)
                    </span>
                    {scan.repositoryName || scan.projectName ? (
                      <p className="text-sm text-white mt-1 font-mono">
                        {[scan.teamName, scan.projectName, scan.repositoryName]
                          .filter(Boolean)
                          .join(" / ")}
                      </p>
                    ) : (
                      <p className="text-xs text-amber-400 mt-1">
                        Scan legado sem projeto/repositório associado — clique
                        em &quot;Re-executar&quot; para vincular a um
                        repositório.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {!scan.findings || scan.findings.length === 0 ? (
                  <div className="text-center py-12 text-gray-500">
                    <CheckCircle2 className="w-12 h-12 mx-auto mb-4 text-emerald-500/50" />
                    Nenhuma vulnerabilidade encontrada pelo OWASP ZAP.
                  </div>
                ) : (
                  scan.findings
                    .slice()
                    .sort((a, b) => b.severity.localeCompare(a.severity))
                    .map((f, i) => (
                      <div
                        key={i}
                        className="bg-[#161b22] border border-gray-800 rounded-lg overflow-hidden"
                      >
                        <div className="p-4 border-b border-gray-800 flex items-start justify-between gap-4">
                          <div>
                            <div className="flex items-center gap-2 mb-1">
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase ${
                                  f.severity === "Crítica"
                                    ? "bg-red-500/20 text-red-500"
                                    : f.severity === "Alta"
                                      ? "bg-orange-500/20 text-orange-500"
                                      : f.severity === "Média"
                                        ? "bg-yellow-500/20 text-yellow-500"
                                        : "bg-blue-500/20 text-blue-500"
                                }`}
                              >
                                {f.severity}
                              </span>
                              <span className="text-sm font-semibold text-white">
                                {f.name}
                              </span>
                            </div>
                            {/* {f.url && (
                            <p className="text-xs text-gray-400 font-mono truncate max-w-xl">
                              {f.url}
                            </p>
                          )} */}
                          </div>
                          {/* {f.reference && (
                          <a
                            href={f.reference}
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-400 hover:text-blue-300 p-1 bg-blue-500/10 rounded"
                          >
                            <ExternalLink className="w-4 h-4" />
                          </a>
                        )} */}
                        </div>
                        {/* <div className="p-4 space-y-4">
                        {f.evidence && (
                          <div>
                            <span className="text-[10px] uppercase text-gray-500 mb-1 block">
                              Evidência / Código
                            </span>
                            <pre className="bg-black/50 p-3 rounded text-[11px] font-mono text-gray-300 overflow-x-auto border border-gray-800">
                              {f.evidence}
                            </pre>
                          </div>
                        )}
                        {f.description && (
                          <div>
                            <span className="text-[10px] uppercase text-gray-500 mb-1 block">
                              Descrição
                            </span>
                            <div className="text-xs text-gray-300">
                              <MarkdownRenderer content={f.description} />
                            </div>
                          </div>
                        )}
                        {f.solution && (
                          <div>
                            <span className="text-[10px] uppercase text-emerald-500 mb-1 block">
                              Como corrigir
                            </span>
                            <div className="text-xs text-gray-300">
                              <MarkdownRenderer content={f.solution} />
                            </div>
                          </div>
                        )}
                      </div> */}
                      </div>
                    ))
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}
