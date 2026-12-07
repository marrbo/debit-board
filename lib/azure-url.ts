import type { AzureDeploymentType } from "@/types/IAzureSettings";

export interface AzureUrlConfig {
  deploymentType?: AzureDeploymentType | string | null;
  instanceUrl?: string | null;
  azureCollection?: string | null;
}

/**
 * Resolve o tipo de ambiente Azure (`cloud` ou `server`) com fallback retroativo
 * para registros antigos que ainda não possuem `deploymentType` salvo.
 */
export function resolveAzureDeploymentType(
  config?: AzureUrlConfig | null,
): AzureDeploymentType {
  if (config?.deploymentType === "cloud") return "cloud";
  if (config?.deploymentType === "server") return "server";
  const url = (config?.instanceUrl ?? "").toLowerCase();
  if (url.includes("dev.azure.com") || url.includes(".visualstudio.com")) {
    return "cloud";
  }
  return "server";
}

function cleanSegment(value?: string | null): string {
  return (value ?? "").trim().replace(/^\/+|\/+$/g, "");
}

/**
 * Monta a URL base da Organization (Cloud) ou Collection (Server) sem duplicar
 * segmentos nem adicionar `/tfs` indevidamente em Azure Cloud.
 */
export function buildAzureCollectionBaseUrl(config: AzureUrlConfig): string {
  const deploymentType = resolveAzureDeploymentType(config);
  const baseUrl = (config.instanceUrl ?? "").trim().replace(/\/+$/, "");
  if (!baseUrl) return "";

  if (deploymentType === "cloud") {
    const org = cleanSegment(config.azureCollection);
    if (!org) return baseUrl;

    try {
      const parsed = new URL(baseUrl);
      // *.visualstudio.com já embute a organização no subdomínio
      if (parsed.hostname.toLowerCase().endsWith(".visualstudio.com")) {
        return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
      }
      const pathParts = parsed.pathname.split("/").filter(Boolean);
      if (
        pathParts.length > 0 &&
        pathParts[pathParts.length - 1].toLowerCase() === org.toLowerCase()
      ) {
        return baseUrl;
      }
      return `${baseUrl}/${encodeURIComponent(org)}`;
    } catch {
      if (baseUrl.toLowerCase().endsWith(`/${org.toLowerCase()}`)) {
        return baseUrl;
      }
      return `${baseUrl}/${org}`;
    }
  }

  const collection = cleanSegment(config.azureCollection) || "DefaultCollection";
  const lowerBase = baseUrl.toLowerCase();
  const lowerCol = collection.toLowerCase();

  if (lowerBase.endsWith(`/tfs/${lowerCol}`)) {
    return baseUrl;
  }
  if (lowerBase.endsWith("/tfs")) {
    return `${baseUrl}/${collection}`;
  }
  return `${baseUrl}/tfs/${collection}`;
}

/**
 * Monta a URL base do serviço de Code Search do Azure.
 * Em Azure Cloud (`dev.azure.com`), o endpoint de busca fica em `almsearch.dev.azure.com`.
 */
export function buildAzureSearchBaseUrl(config: AzureUrlConfig): string {
  const deploymentType = resolveAzureDeploymentType(config);
  const collectionBase = buildAzureCollectionBaseUrl(config);
  if (!collectionBase) return "";
  if (deploymentType !== "cloud") return collectionBase;

  try {
    const parsed = new URL(collectionBase);
    const host = parsed.hostname.toLowerCase();
    if (host === "dev.azure.com") {
      parsed.hostname = "almsearch.dev.azure.com";
      return parsed.toString().replace(/\/+$/, "");
    }
    if (host.endsWith(".visualstudio.com") && !host.includes(".almsearch.")) {
      parsed.hostname = host.replace(
        ".visualstudio.com",
        ".almsearch.visualstudio.com",
      );
      return parsed.toString().replace(/\/+$/, "");
    }
  } catch {
    // fallback para collectionBase
  }
  return collectionBase;
}

/**
 * Monta URL de repositório Git no portal web do Azure DevOps (Cloud ou Server).
 */
export function buildAzureRepoWebUrl(
  config: AzureUrlConfig,
  project: string,
  repository: string,
  filePath?: string,
): string {
  const base = buildAzureCollectionBaseUrl(config);
  if (!base || !project || !repository) return "";
  const repoUrl = `${base}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repository)}`;
  if (!filePath) return repoUrl;
  return `${repoUrl}?path=${encodeURIComponent(filePath)}&_a=contents`;
}
