// lib/scanner/scanner-registry.ts
// Registry de scanners disponíveis. Permite registrar novos adaptadores
// e recuperar por tipo/origem.

import type { IScanner, ScannerType, ScannerOrigin } from "./scanner-interface";
import { AzureSearchCodeScanner } from "./azure-search-code.scanner";
import { ZapScanner } from "./zap.scanner";
import { AiSastScanner } from "./ai-sast.scanner";
import {
  CONNECTOR_MANIFESTS,
  type ConnectorManifest,
} from "@/lib/connectors/connector-manifest";

// Placeholders futuros — implementar quando as integrações estiverem prontas
// import { SonarQubeScanner } from "./sonarqube.scanner";
// import { TrivyScanner } from "./trivy.scanner";

const scanners: IScanner[] = [
  new AzureSearchCodeScanner(),
  new ZapScanner(),
  new AiSastScanner(),
  // new SonarQubeScanner(),
  // new TrivyScanner(),
];

export function getScannerByOrigin(origin: ScannerOrigin): IScanner | undefined {
  return scanners.find(s => s.origin === origin);
}

export function getScannerByType(type: ScannerType): IScanner[] {
  return scanners.filter(s => s.type === type);
}

export function listScanners(): Array<{
  origin: ScannerOrigin;
  type: ScannerType;
  label: string;
  description?: string;
}> {
  return scanners.map(s => ({
    origin: s.origin,
    type: s.type,
    label: s.label,
    description: s.description,
  }));
}

export function registerScanner(scanner: IScanner): void {
  scanners.push(scanner);
}

export function listConnectorManifests(): ConnectorManifest[] {
  return CONNECTOR_MANIFESTS;
}

export function getConnectorManifest(id: string): ConnectorManifest | undefined {
  return CONNECTOR_MANIFESTS.find((m) => m.id === id);
}
