// lib/scanner/scanner-interface.ts
// Abstração de Scanner (Strategy Pattern) — permite adicionar novas
// ferramentas (SonarQube, Trivy, Snyk, etc.) sem modificar o core do
// pipeline de scan.

import type { IVulnerabilityPattern } from "@/types/IVulnerabilityPattern";

export type ScannerType = "sast" | "dast" | "sca" | "container" | "iast";

export type ConnectorCategory = ScannerType | "apm" | "vcs";

export type ScannerOrigin =
  | "azure-search-code"
  | "sonarqube"
  | "trivy"
  | "dependency-track"
  | "snyk"
  | "zap"
  | "ai-sast"
  | "datadog"
  | "dynatrace";

export interface ScannerSettings {
  /** URL base da ferramenta / instância */
  instanceUrl?: string;
  /** Token / API Key / PAT */
  token?: string;
  /** Username (quando aplicável) */
  username?: string;
  /** Ignorar erros de TLS (self-signed, etc.) */
  ignoreTls?: boolean;
  /** Configurações específicas da ferramenta (chave-valor livre) */
  [key: string]: unknown;
}

/**
 * Resultado bruto de execução de um pattern/scanner.
 * Um pattern pode retornar múltiplos findings (ocorrências).
 */
export interface ScannerFinding {
  /** Caminho do arquivo onde o finding foi detectado */
  filePath: string;
  /** Nome do arquivo */
  fileName: string;
  /** Projeto/repositório de origem */
  project: string;
  repository: string;
  branch: string;
  /** Quantidade de ocorrências neste arquivo */
  hitCount: number;
  /** Offsets dos hits no arquivo (para destacar no editor) */
  hits?: Array<{ charOffset: number; length: number }>;
  /** Trecho de código (snippet) quando disponível */
  snippet?: string;
  /** Número da linha (quando disponível) */
  lineNumber?: number;
  /** Severidade sugerida pelo scanner (pode ser ajustada pelo pattern) */
  severity?: "low" | "medium" | "high" | "critical";
}

/**
 * Resultado de execução de um único pattern.
 */
export interface ScannerPatternResult {
  patternId: string;
  patternName: string;
  category: string;
  severity: "low" | "medium" | "high" | "critical";
  slaHours: number;
  query?: string; // query usada pelo scanner (ex.: SQL do SonarQube, regex do Trivy)
  findings: ScannerFinding[];
  error?: string;
}

/**
 * Resultado completo de execução de scan.
 */
export interface ScannerExecutionResult {
  /** Total de ocorrências encontradas */
  totalOccurrences: number;
  /** Total de patterns executados */
  patternCount: number;
  /** Total de patterns que falharam */
  failedPatterns: number;
  /** Resultado por pattern */
  patterns: ScannerPatternResult[];
  /** Resumo agregado por projeto/repositório (para o campo summary do Scan) */
  summary?: Array<{
    project?: string;
    repository?: string;
    occurrences: number;
  }>;
}

/**
 * Contexto de execução passado para cada scanner.
 */
export interface ScannerContext {
  tenantId: string;
  settings: ScannerSettings;
  patterns: IVulnerabilityPattern[];
  /** scanId gerado para este scan (para vincular findings) */
  scanId: string;
}

/**
 * Interface que todo scanner deve implementar.
 */
export interface IScanner {
  /** Tipo do scanner (sast, dast, sca, container) */
  readonly type: ScannerType;
  /** Origem da ferramenta (azure-search-code, sonarqube, trivy, etc.) */
  readonly origin: ScannerOrigin;
  /** Nome amigável exibido na UI */
  readonly label: string;
  /** Descrição curta da ferramenta */
  readonly description?: string;

  /**
   * Verifica se o scanner está configurado e disponível para uso.
   */
  isAvailable(settings: ScannerSettings): boolean | Promise<boolean>;

  /**
   * Executa o scan sobre os patterns informados.
   */
  execute(context: ScannerContext): Promise<ScannerExecutionResult>;
}

/**
 * Contrato base para conectores externos (Scanners, APM Datadog/Dynatrace, VCS)
 * com isolamento explícito por Tenant.
 */
export interface ConnectorContext {
  tenantId: string;
  teamId?: string;
  projectId?: string;
  repositoryId?: string;
  settings: ScannerSettings;
}

export interface ConnectorHealth {
  ok: boolean;
  latencyMs?: number;
  message?: string;
}

export interface IConnector {
  readonly id: string;
  readonly category: ConnectorCategory;
  readonly origin: ScannerOrigin;
  readonly label: string;
  healthCheck(context: ConnectorContext): Promise<ConnectorHealth>;
}
