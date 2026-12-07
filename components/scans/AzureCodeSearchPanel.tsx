"use client";

import { useState, useEffect, useCallback } from "react";
import { FileSpreadsheet, FileText } from "lucide-react";
import { parseRepoName } from "@/lib/utils";
import KPICards from "@/components/KPICards";
import Filters from "@/components/Filters";
import Charts from "@/components/Charts";
import ResultsList from "@/components/ResultsList";
import ExcelJS from "exceljs";

interface AzureCodeSearchPanelProps {
  initialQuery?: string;
  azureSettings?: any;
  autoRun?: boolean;
}

export default function AzureCodeSearchPanel({
  initialQuery = "ext:cs AllowAnonymous",
  azureSettings,
  autoRun = true,
}: AzureCodeSearchPanelProps) {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [searchText, setSearchText] = useState("");
  const [selectedProject, setSelectedProject] = useState("");
  const [selectedGerencia, setSelectedGerencia] = useState("");
  const [selectedNucleo, setSelectedNucleo] = useState("");
  const [selectedRepo, setSelectedRepo] = useState("");
  const [groupBy, setGroupBy] = useState("project-detail");

  const fetchData = useCallback(
    async (queryToSend?: string) => {
      setLoading(true);
      setError(null);
      setWarning(null);

      try {
        const payload = {
          searchText: queryToSend || searchQuery,
          skipResults: 0,
          takeResults: 0,
          filters: [],
          searchFilters: {},
          sortOptions: [],
          summarizedHitCountsNeeded: true,
          includeSuggestions: false,
          isInstantSearch: false,
        };

        const res = await fetch(`/api/search`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Settings": encodeURIComponent(JSON.stringify({})),
          },
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          const errorData = await res.json().catch(() => ({}));
          throw new Error(errorData.error || "Erro ao buscar dados");
        }

        const data = await res.json();
        setItems(data.results?.values || []);
        if (data.warning) setWarning(data.warning);
      } catch (err: any) {
        setError(err.message || "Erro ao buscar dados");
      } finally {
        setLoading(false);
      }
    },
    [searchQuery],
  );

  useEffect(() => {
    if (!autoRun) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) void fetchData(initialQuery);
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery, autoRun]);

  const filteredItems = items.filter((item) => {
    const { gerencia, nucleo } = parseRepoName(item.repository);
    const matchesSearch =
      !searchText ||
      item.fileName?.toLowerCase().includes(searchText.toLowerCase()) ||
      item.path?.toLowerCase().includes(searchText.toLowerCase()) ||
      item.project?.toLowerCase().includes(searchText.toLowerCase()) ||
      item.repository?.toLowerCase().includes(searchText.toLowerCase()) ||
      gerencia.toLowerCase().includes(searchText.toLowerCase()) ||
      nucleo.toLowerCase().includes(searchText.toLowerCase());

    const matchesProject = !selectedProject || item.project === selectedProject;
    const matchesGerencia = !selectedGerencia || gerencia === selectedGerencia;
    const matchesNucleo = !selectedNucleo || nucleo === selectedNucleo;
    const matchesRepo = !selectedRepo || item.repository === selectedRepo;

    return (
      matchesSearch &&
      matchesProject &&
      matchesGerencia &&
      matchesNucleo &&
      matchesRepo
    );
  });

  const handleExportExcel = async () => {
    if (filteredItems.length === 0) {
      alert("Não há dados para exportar.");
      return;
    }
    if (!confirm(`Deseja exportar ${filteredItems.length} registros?`)) return;

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Ocorrências");
    worksheet.columns = [
      { header: "Nome do Arquivo", key: "fileName", width: 30 },
      { header: "Caminho", key: "path", width: 40 },
      { header: "Projeto", key: "project", width: 20 },
      { header: "Repositório", key: "repository", width: 20 },
      { header: "Gerência", key: "gerencia", width: 15 },
      { header: "Núcleo", key: "nucleo", width: 20 },
      { header: "Hits", key: "hitCount", width: 10 },
    ];

    filteredItems.forEach((item) => {
      const { gerencia, nucleo } = parseRepoName(item.repository);
      worksheet.addRow({
        fileName: item.fileName,
        path: item.path,
        project: item.project,
        repository: item.repository,
        gerencia,
        nucleo,
        hitCount: item.hitCount || 0,
      });
    });

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `azure_code_search_${new Date().toISOString().split("T")[0]}.xlsx`;
    link.click();
    window.URL.revokeObjectURL(url);
  };

  const handlePrintPDF = () => {
    window.print();
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-error-50 dark:bg-error-500/10 border border-error/30 rounded-lg p-4 text-error text-sm">
          <p className="font-medium">Atenção</p>
          <p className="mt-1">{error}</p>
        </div>
      )}

      {warning && (
        <div className="bg-warning-50 dark:bg-warning-500/10 border border-warning/30 rounded-lg p-4 text-warning text-sm flex items-start gap-3">
          <span>⚠️</span>
          <p>{warning}</p>
        </div>
      )}

      {items.length > 0 && (
        <div className="flex flex-wrap gap-3 justify-end">
          <button
            type="button"
            onClick={handleExportExcel}
            className="btn-secondary text-success"
          >
            <FileSpreadsheet className="w-4 h-4" /> Exportar Excel
          </button>
          <button
            type="button"
            onClick={handlePrintPDF}
            className="btn-secondary"
          >
            <FileText className="w-4 h-4" /> Imprimir / PDF
          </button>
        </div>
      )}

      <KPICards items={filteredItems} />

      <Filters
        allItems={items}
        filteredItems={filteredItems}
        searchText={searchText}
        setSearchText={setSearchText}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedProject={selectedProject}
        setSelectedProject={setSelectedProject}
        selectedGerencia={selectedGerencia}
        setSelectedGerencia={setSelectedGerencia}
        selectedNucleo={selectedNucleo}
        setSelectedNucleo={setSelectedNucleo}
        selectedRepo={selectedRepo}
        setSelectedRepo={setSelectedRepo}
        groupBy={groupBy}
        setGroupBy={setGroupBy}
        onSearch={() => fetchData(searchQuery)}
        disabled={loading}
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-elevated border border-default rounded-lg p-5 shadow-sm">
          <h2 className="text-xs font-semibold text-muted uppercase tracking-wider mb-4">
            Projeto x Quantidade (Hits)
          </h2>
          <div className="h-64">
            <Charts data={filteredItems} type="project" />
          </div>
        </div>
        <div className="bg-elevated border border-default rounded-lg p-5 shadow-sm">
          <h2 className="text-xs font-semibold text-muted uppercase tracking-wider mb-4">
            Projeto x Repositórios x Ocorrências
          </h2>
          <div className="h-64">
            <Charts data={filteredItems} type="project-detail" />
          </div>
        </div>
      </div>

      {items.length > 0 && (
        <div className="text-right text-xs text-muted">
          Total de registros carregados:{" "}
          <strong className="text-heading">{items.length}</strong>
        </div>
      )}

      <ResultsList
        items={filteredItems}
        groupByMode={groupBy}
        azureSettings={azureSettings}
      />
    </div>
  );
}
