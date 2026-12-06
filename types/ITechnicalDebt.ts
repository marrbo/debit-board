// types/ITechnicalDebt.ts
// Modelo de Débitos Técnicos (Technical Debt) — entidade consolidada
// criada a partir de uma ou mais Observations, agrupadas por categoria
// e subcategoria. Nomenclatura alinhada a padrões da indústria (OWASP,
// CWE, CVSS, ISO/IEC 5055, SEI CWE Top 25).

import type { Document, Types } from "mongoose";

export type TechnicalDebtSeverity = "low" | "medium" | "high" | "critical";

export type TechnicalDebtStatus =
  | "open"        // Detectado, aguardando ação
  | "acknowledged"// Reconhecido pelo time responsável
  | "in_progress" // Em correção
  | "resolved"    // Corrigido e validado
  | "wont_fix"    // Não será corrigir (risco aceito)
  | "expired";    // SLA expirado sem correção

export type TechnicalDebtCategory =
  | "security"        // Segurança (OWASP Top 10, CWE)
  | "code_quality"    // Qualidade de código (SonarQube code smells)
  | "reliability"     // Confiabilidade / disponibilidade
  | "performance"     // Performance / eficiência
  | "maintainability" // Manutenibilidade (dívida de design/arquitetura)
  | "compliance";     // Conformidade (LGPD, PCI-DSS, etc.)

export interface TechnicalDebtSourceObservation {
  observationId: Types.ObjectId;
  patternId?: Types.ObjectId;
  filePath: string;
  project: string;
  repository: string;
  branch: string;
  severity: TechnicalDebtSeverity;
}

export interface ITechnicalDebt extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;

  /** Identificador estável: TD-YYYYMMDD-XXXXXX */
  debtId: string;

  /** Título curto e legível para gestores e analistas */
  title: string;

  /** Descrição detalhada em Markdown */
  description?: string;

  /** Plano de remediação em Markdown */
  remediationPlan?: string;

  /** Categoria de negócio (segurança, qualidade, performance, etc.) */
  category: TechnicalDebtCategory;

  /** Subcategoria específica (ex.: SQL Injection, Hardcoded Secrets) */
  subcategory: string;

  /** Severidade agregada das observations de origem */
  severity: TechnicalDebtSeverity;

  /** Status do ciclo de vida do débito técnico */
  status: TechnicalDebtStatus;

  /** Horas de SLA para resolução, contadas de createdAt */
  slaHours: number;

  /** Observations de origem que geraram este débito técnico */
  sourceObservations: TechnicalDebtSourceObservation[];

  /** Quais patterns de vulnerabilidade estão envolvidos */
  relatedPatternIds: Types.ObjectId[];

  /** Quem criou o débito técnico */
  createdBy: Types.ObjectId;
  createdByName?: string;

  /** Responsável pela correção */
  assignedTo?: Types.ObjectId;
  assignedToName?: string;

  firstSeen: Date;
  dueAt: Date;
  resolvedAt?: Date;

  /** Evidência de correção (link para PR, commit, etc.) */
  evidenceUrl?: string;

  /** Notas de auditoria / histórico de decisões */
  notes?: string;

  createdAt: Date;
  updatedAt: Date;
}
