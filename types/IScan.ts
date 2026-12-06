import type { Document, Types } from "mongoose";

export type ScanStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type ScanType = "sast" | "dast" | "sca" | "container" | "iast";

export type ScanOrigin =
  | "azure-search-code"
  | "sonarqube"
  | "trivy"
  | "dependency-track"
  | "snyk"
  | "zap"
  | "ai-sast";

export interface IScanSummaryEntry {
  azureCollection?: string;
  project?: string;
  repository?: string;
  occurrences: number;
}

export interface IScan extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  scanId: string;

  /** Tipo genérico: "sast" ou "dast" */
  type: ScanType;

  /** Ferramenta específica que executou o scan */
  origin: ScanOrigin;

  scanDate: Date;
  completedAt?: Date;
  status: ScanStatus;

  // Campos SAST
  totalOccurrences: number;
  patternCount: number;
  failedPatterns: number;
  riskScore: number;
  riskBand: "minimal" | "low" | "moderate" | "high" | "critical";
  profileId?: Types.ObjectId;
  profileName?: string;
  rerunOfScanId?: Types.ObjectId;
  summary: IScanSummaryEntry[];

  // Escopo organizacional (Time > Projeto > Repositório)
  teamId?: Types.ObjectId | null;
  teamName?: string | null;
  projectId?: Types.ObjectId | null;
  projectName?: string | null;
  repositoryId?: Types.ObjectId | null;
  repositoryName?: string | null;

  // Campos DAST
  targetUrl?: string;
  ignoreSsl?: boolean;
  createdAt?: Date;

  // Progresso
  progress?: {
    completed: number;
    total: number;
    stage?: string;
    message?: string;
  };

  // Comuns
  durationMs?: number;
  errorMessage?: string;
}
