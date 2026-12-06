import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { generateFooter, generateHeader } from "@/components/DataTable/pdfShared";
import type { InsightsSnapshot } from "@/lib/ai/insights-rag";

interface InsightsPDFInput {
  teamName: string;
  rangeLabel?: string;
  dbqlQuery?: string;
  generatedAt: Date;
  snapshot: InsightsSnapshot;
  ragAnswer?: string;
}

export async function exportInsightsPDF(data: InsightsPDFInput) {
  const doc = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "a4",
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 10;

  generateHeader(doc, {
    title: "Debit Board — Insights ASPM",
    subtitle: `Time: ${data.teamName || "Todos os times"}${data.rangeLabel ? ` · Período: ${data.rangeLabel}` : ""}`,
    generatedAt: data.generatedAt,
  });

  let y = 30;

  if (data.dbqlQuery) {
    doc.setFontSize(8);
    doc.setFont("helvetica", "italic");
    doc.setTextColor(100, 116, 139);
    doc.text(`Filtro DBQL: ${data.dbqlQuery}`, margin, y);
    y += 6;
  }

  const { metrics, hierarchy } = data.snapshot;

  autoTable(doc, {
    startY: y,
    head: [
      [
        "Observações Abertas",
        "Críticas / Altas",
        "SLAs Vencidos",
        "Correlações APM",
        "Sinais APM",
        "Projetos / Repositórios",
      ],
    ],
    body: [
      [
        String(metrics.totalOpenObservations),
        `${metrics.criticalCount} / ${metrics.highCount}`,
        String(metrics.slaBreachedCount),
        String(metrics.runtimeCorrelatedCount),
        String(metrics.apmSignalsCount),
        `${hierarchy.projectsCount} / ${hierarchy.repositoriesCount}`,
      ],
    ],
    styles: { fontSize: 9, cellPadding: 3 },
    headStyles: { fillColor: [30, 41, 59], textColor: 255 },
    margin: { left: margin, right: margin },
  });

  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;

  if (data.snapshot.topRepositories.length > 0) {
    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(30, 41, 59);
    doc.text("Top Repositórios (Risco + Runtime APM)", margin, y);
    y += 4;

    autoTable(doc, {
      startY: y,
      head: [["Projeto", "Repositório", "Abertas", "Crít / Altas", "Correlações APM"]],
      body: data.snapshot.topRepositories.map((r) => [
        r.project,
        r.repository,
        String(r.openCount),
        String(r.criticalHighCount),
        String(r.apmCorrelations),
      ]),
      styles: { fontSize: 8, cellPadding: 2.5 },
      headStyles: { fillColor: [51, 65, 85], textColor: 255 },
      margin: { left: margin, right: margin },
    });

    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  }

  if (data.snapshot.recommendations.length > 0) {
    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(30, 41, 59);
    doc.text("Recomendações Acionáveis", margin, y);
    y += 4;

    autoTable(doc, {
      startY: y,
      head: [["Prioridade", "Escopo", "Recomendação", "Ação", "Compliance"]],
      body: data.snapshot.recommendations.map((rec) => [
        rec.priority,
        rec.scope,
        rec.title,
        rec.action,
        rec.complianceTag,
      ]),
      styles: { fontSize: 8, cellPadding: 2.5 },
      headStyles: { fillColor: [51, 65, 85], textColor: 255 },
      margin: { left: margin, right: margin },
    });

    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  }

  if (data.ragAnswer) {
    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(30, 41, 59);
    doc.text("Análise do Copiloto RAG", margin, y);
    y += 5;

    doc.setFontSize(8.5);
    doc.setFont("helvetica", "normal");
    const lines = doc.splitTextToSize(data.ragAnswer, pageWidth - margin * 2);
    doc.text(lines, margin, y);
  }

  generateFooter(doc);
  doc.save(`insights-aspm-${new Date().toISOString().slice(0, 10)}.pdf`);
}
