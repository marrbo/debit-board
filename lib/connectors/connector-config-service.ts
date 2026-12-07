import type mongoose from "mongoose";
import { z } from "zod";
import { connectToDatabase } from "@/lib/mongodb";
import {
  ConnectorConfig,
  type AiProfileProvider,
  type AiProfilePurpose,
  type IAiProfile,
} from "@/models/ConnectorConfig";
import { Tenant } from "@/models/Tenant";
import { resolveAzureDeploymentType } from "@/lib/azure-url";
import type { AzureDeploymentType } from "@/types/IAzureSettings";
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
} from "@/lib/security/secret-box";

export interface SanitizedAiProfile {
  id: string;
  name: string;
  provider: AiProfileProvider;
  purpose: AiProfilePurpose;
  baseUrl: string;
  model: string;
  availableModels: string[];
  hasApiKey: boolean;
  apiKeyMasked: string;
  isDefault: boolean;
  enabled: boolean;
}

export interface SanitizedAzureConfig {
  deploymentType: AzureDeploymentType;
  instanceUrl: string;
  azureCollection: string;
  username: string;
  defaultProject: string;
  defaultRepository: string;
  reportTitle: string;
  ignoreTlsErrors: boolean;
  hasPat: boolean;
  patMasked: string;
}

export interface SanitizedConnectorConfig {
  connectorId: string;
  enabled: boolean;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  ignoreTlsErrors: boolean;
  timeoutMs?: number;
  notes?: string;
  aiProfiles?: SanitizedAiProfile[];
  azureSettings?: SanitizedAzureConfig;
  updatedAt?: string;
}

const DEFAULT_OLLAMA_BASE =
  process.env.OLLAMA_BASE_URL || "http://localhost:11434";
const DEFAULT_OLLAMA_MODEL = process.env.OLLAMA_CHAT_MODEL || "qwen3.5:4b";
const DEFAULT_ZAP_BASE =
  process.env.ZAP_URL ||
  (process.env.RUNNING_IN_CONTAINER === "true"
    ? "http://debitboard-zap:8090"
    : "http://localhost:8090");

export function getDefaultAiProfiles(): IAiProfile[] {
  return [
    {
      id: "local-6gb",
      name: "Ollama Local",
      provider: "ollama",
      purpose: "all",
      baseUrl: DEFAULT_OLLAMA_BASE,
      model: DEFAULT_OLLAMA_MODEL,
      availableModels: [DEFAULT_OLLAMA_MODEL, "nomic-embed-text"],
      isDefault: true,
      enabled: true,
    },
  ];
}

function sanitizeAiProfile(p: IAiProfile): SanitizedAiProfile {
  const plain = decryptSecret(p.apiKeyEncrypted);
  return {
    id: p.id,
    name: p.name,
    provider: p.provider,
    purpose: p.purpose,
    baseUrl: p.baseUrl,
    model: p.model,
    availableModels: Array.isArray(p.availableModels)
      ? p.availableModels
      : [p.model],
    hasApiKey: Boolean(plain),
    apiKeyMasked: maskSecret(plain),
    isDefault: Boolean(p.isDefault),
    enabled: Boolean(p.enabled),
  };
}

export async function getTenantConnectorConfig(
  tenantId: mongoose.Types.ObjectId,
  connectorId: string,
): Promise<SanitizedConnectorConfig> {
  await connectToDatabase();

  const [doc, tenant] = await Promise.all([
    ConnectorConfig.findOne({ tenantId, connectorId }).lean(),
    connectorId === "azure-search-code"
      ? Tenant.findById(tenantId).select("azureSettings").lean()
      : Promise.resolve(null),
  ]);

  if (connectorId === "azure-search-code") {
    const az = (tenant?.azureSettings ?? {}) as Record<string, unknown>;
    const rawPat = typeof az.pat === "string" ? decryptSecret(az.pat) : "";
    return {
      connectorId,
      enabled: doc ? Boolean(doc.enabled) : true,
      baseUrl: typeof az.instanceUrl === "string" ? az.instanceUrl : "",
      hasApiKey: Boolean(rawPat),
      apiKeyMasked: maskSecret(rawPat),
      ignoreTlsErrors: Boolean(az.ignoreTlsErrors),
      azureSettings: {
        deploymentType: resolveAzureDeploymentType({
          deploymentType:
            typeof az.deploymentType === "string" ? az.deploymentType : undefined,
          instanceUrl: typeof az.instanceUrl === "string" ? az.instanceUrl : "",
        }),
        instanceUrl: typeof az.instanceUrl === "string" ? az.instanceUrl : "",
        azureCollection:
          typeof az.azureCollection === "string"
            ? az.azureCollection
            : "DefaultCollection",
        username: typeof az.username === "string" ? az.username : "",
        defaultProject:
          typeof az.defaultProject === "string" ? az.defaultProject : "",
        defaultRepository:
          typeof az.defaultRepository === "string" ? az.defaultRepository : "",
        reportTitle: typeof az.reportTitle === "string" ? az.reportTitle : "",
        ignoreTlsErrors: Boolean(az.ignoreTlsErrors),
        hasPat: Boolean(rawPat),
        patMasked: maskSecret(rawPat),
      },
      updatedAt: doc?.updatedAt
        ? new Date(doc.updatedAt).toISOString()
        : undefined,
    };
  }

  if (connectorId === "ai-sast") {
    const profiles =
      doc?.aiProfiles && doc.aiProfiles.length > 0
        ? doc.aiProfiles
        : getDefaultAiProfiles();
    return {
      connectorId,
      enabled: doc ? Boolean(doc.enabled) : true,
      baseUrl: doc?.baseUrl || DEFAULT_OLLAMA_BASE,
      hasApiKey: false,
      apiKeyMasked: "",
      ignoreTlsErrors: Boolean(doc?.ignoreTlsErrors),
      aiProfiles: profiles.map(sanitizeAiProfile),
      updatedAt: doc?.updatedAt
        ? new Date(doc.updatedAt).toISOString()
        : undefined,
    };
  }

  const plainKey = decryptSecret(doc?.apiKeyEncrypted);
  const fallbackBase = connectorId === "owasp-zap" ? DEFAULT_ZAP_BASE : "";

  return {
    connectorId,
    enabled: doc ? Boolean(doc.enabled) : true,
    baseUrl: doc?.baseUrl || fallbackBase,
    hasApiKey: Boolean(plainKey),
    apiKeyMasked: maskSecret(plainKey),
    ignoreTlsErrors: Boolean(doc?.ignoreTlsErrors),
    timeoutMs: doc?.timeoutMs,
    notes: doc?.notes,
    updatedAt: doc?.updatedAt
      ? new Date(doc.updatedAt).toISOString()
      : undefined,
  };
}

export async function getTenantConnectorStatusMap(
  tenantId: mongoose.Types.ObjectId,
): Promise<
  Record<
    string,
    { enabled: boolean; configured: boolean; profilesCount?: number }
  >
> {
  await connectToDatabase();
  const [docs, tenant] = await Promise.all([
    ConnectorConfig.find({ tenantId }).lean(),
    Tenant.findById(tenantId).select("azureSettings").lean(),
  ]);

  const map: Record<
    string,
    { enabled: boolean; configured: boolean; profilesCount?: number }
  > = {};

  for (const d of docs) {
    const hasCustomKey = Boolean(d.apiKeyEncrypted);
    const hasCustomBase = Boolean(d.baseUrl);
    const profilesCount = Array.isArray(d.aiProfiles)
      ? d.aiProfiles.length
      : undefined;
    map[d.connectorId] = {
      enabled: Boolean(d.enabled),
      configured: hasCustomKey || hasCustomBase || (profilesCount ?? 0) > 0,
      profilesCount,
    };
  }

  const az = (tenant?.azureSettings ?? {}) as Record<string, unknown>;
  const azureConfigured = Boolean(
    az.instanceUrl &&
    az.instanceUrl !== "https://example.com" &&
    az.pat &&
    az.pat !== "pat",
  );
  map["azure-search-code"] = {
    enabled: map["azure-search-code"]?.enabled ?? true,
    configured: azureConfigured,
  };

  if (!map["ai-sast"]) {
    map["ai-sast"] = { enabled: true, configured: true, profilesCount: 1 };
  }

  return map;
}

const AiProfileInputSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  provider: z.enum(["ollama", "openai-compatible"]),
  purpose: z.enum(["all", "sast", "insights", "central"]),
  baseUrl: z.string().url().max(500),
  model: z.string().min(1).max(150),
  availableModels: z.array(z.string().min(1).max(150)).max(50).optional(),
  apiKey: z.string().max(1000).optional(),
  isDefault: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const AzureSettingsInputSchema = z.object({
  deploymentType: z.enum(["cloud", "server"]).optional(),
  instanceUrl: z.string().url().max(500),
  azureCollection: z.string().min(1).max(120),
  pat: z.string().max(1000).optional(),
  username: z.string().max(120).optional(),
  defaultProject: z.string().max(120).optional(),
  defaultRepository: z.string().max(120).optional(),
  reportTitle: z.string().max(200).optional(),
  ignoreTlsErrors: z.boolean().optional(),
});

export const ConnectorUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  baseUrl: z.string().max(500).optional(),
  apiKey: z.string().max(1000).optional(),
  ignoreTlsErrors: z.boolean().optional(),
  timeoutMs: z.number().int().min(1000).max(600000).optional(),
  notes: z.string().max(1000).optional(),
  aiProfiles: z.array(AiProfileInputSchema).min(1).max(15).optional(),
  azureSettings: AzureSettingsInputSchema.optional(),
});

export async function saveTenantConnectorConfig(
  tenantId: mongoose.Types.ObjectId,
  connectorId: string,
  rawPayload: unknown,
  updatedBy?: string,
): Promise<SanitizedConnectorConfig> {
  const parsed = ConnectorUpdateSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; "),
    );
  }
  const input = parsed.data;
  await connectToDatabase();

  const existing = await ConnectorConfig.findOne({
    tenantId,
    connectorId,
  }).lean();

  if (connectorId === "azure-search-code" && input.azureSettings) {
    const tenant = await Tenant.findById(tenantId)
      .select("azureSettings")
      .lean();
    const prevAz = (tenant?.azureSettings ?? {}) as Record<string, unknown>;
    const nextPat =
      input.azureSettings.pat && input.azureSettings.pat.trim().length > 0
        ? input.azureSettings.pat.trim()
        : typeof prevAz.pat === "string"
          ? prevAz.pat
          : "";

    const deploymentType = resolveAzureDeploymentType({
      deploymentType:
        input.azureSettings.deploymentType ??
        (typeof prevAz.deploymentType === "string"
          ? prevAz.deploymentType
          : undefined),
      instanceUrl: input.azureSettings.instanceUrl.trim(),
    });

    await Tenant.findByIdAndUpdate(tenantId, {
      azureSettings: {
        deploymentType,
        instanceUrl: input.azureSettings.instanceUrl.trim(),
        azureCollection: input.azureSettings.azureCollection.trim(),
        pat: nextPat,
        username: input.azureSettings.username?.trim() ?? "",
        defaultProject: input.azureSettings.defaultProject?.trim() ?? "",
        defaultRepository: input.azureSettings.defaultRepository?.trim() ?? "",
        reportTitle: input.azureSettings.reportTitle?.trim() ?? "",
        ignoreTlsErrors: Boolean(input.azureSettings.ignoreTlsErrors),
      },
    });
  }

  const updateFields: Record<string, unknown> = {
    enabled: input.enabled ?? existing?.enabled ?? true,
    updatedBy,
  };

  if (typeof input.baseUrl === "string") {
    updateFields.baseUrl = input.baseUrl.trim();
  }
  if (typeof input.ignoreTlsErrors === "boolean") {
    updateFields.ignoreTlsErrors = input.ignoreTlsErrors;
  }
  if (typeof input.timeoutMs === "number") {
    updateFields.timeoutMs = input.timeoutMs;
  }
  if (typeof input.notes === "string") {
    updateFields.notes = input.notes.trim();
  }
  if (input.apiKey && input.apiKey.trim().length > 0) {
    updateFields.apiKeyEncrypted = encryptSecret(input.apiKey.trim());
  }

  if (connectorId === "ai-sast" && input.aiProfiles) {
    const prevMap = new Map((existing?.aiProfiles ?? []).map((p) => [p.id, p]));
    const hasDefault = input.aiProfiles.some((p) => p.isDefault);
    updateFields.aiProfiles = input.aiProfiles.map((p, idx) => {
      const prev = prevMap.get(p.id);
      const apiKeyEncrypted =
        p.apiKey && p.apiKey.trim().length > 0
          ? encryptSecret(p.apiKey.trim())
          : prev?.apiKeyEncrypted;
      const modelsSet = new Set([p.model, ...(p.availableModels ?? [])]);
      return {
        id: p.id.trim(),
        name: p.name.trim(),
        provider: p.provider,
        purpose: p.purpose,
        baseUrl: p.baseUrl.trim().replace(/\/+$/, ""),
        model: p.model.trim(),
        availableModels: Array.from(modelsSet),
        apiKeyEncrypted,
        isDefault: hasDefault ? Boolean(p.isDefault) : idx === 0,
        enabled: p.enabled ?? true,
      };
    });
  }

  await ConnectorConfig.findOneAndUpdate(
    { tenantId, connectorId },
    { $set: updateFields },
    { upsert: true, new: true },
  );

  return getTenantConnectorConfig(tenantId, connectorId);
}

export interface ResolvedAiProfile {
  id: string;
  name: string;
  provider: AiProfileProvider;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export async function resolveAiProfileForTenant(
  tenantId: mongoose.Types.ObjectId | null,
  purpose: "sast" | "insights" | "central",
): Promise<ResolvedAiProfile> {
  if (tenantId) {
    try {
      await connectToDatabase();
      const doc = await ConnectorConfig.findOne({
        tenantId,
        connectorId: "ai-sast",
      }).lean();

      const enabledProfiles = (doc?.aiProfiles ?? []).filter((p) => p.enabled);
      const chosen =
        enabledProfiles.find((p) => p.purpose === purpose) ??
        enabledProfiles.find(
          (p) => p.purpose === "central" && purpose === "insights",
        ) ??
        enabledProfiles.find((p) => p.purpose === "all") ??
        enabledProfiles.find((p) => p.isDefault) ??
        enabledProfiles[0];

      if (chosen) {
        return {
          id: chosen.id,
          name: chosen.name,
          provider: chosen.provider,
          baseUrl: chosen.baseUrl.replace(/\/+$/, ""),
          model: chosen.model,
          apiKey: decryptSecret(chosen.apiKeyEncrypted),
        };
      }
    } catch {
      // Fallback para Ollama local de 6 GB RAM
    }
  }

  return {
    id: "local-6gb",
    name: "Ollama Local",
    provider: "ollama",
    baseUrl: DEFAULT_OLLAMA_BASE.replace(/\/+$/, ""),
    model: DEFAULT_OLLAMA_MODEL,
    apiKey: "",
  };
}
