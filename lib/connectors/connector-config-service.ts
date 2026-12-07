import * as Sentry from "@sentry/nextjs";
import type mongoose from "mongoose";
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
import {
  createValidationSchema,
  isRecord,
  isValidationFailure as isFail,
  validationFailure as fail,
  type ValidationIssue as Issue,
  type ValidationResult,
} from "@/lib/validation/validation";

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
    const rawAzureSettings: unknown = tenant?.azureSettings;
    const az = isRecord(rawAzureSettings) ? rawAzureSettings : {};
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
            typeof az.deploymentType === "string"
              ? az.deploymentType
              : undefined,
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

  const rawAzureSettings: unknown = tenant?.azureSettings;
  const az = isRecord(rawAzureSettings) ? rawAzureSettings : {};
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

function isValidUrl(v: string): boolean {
  try {
    new URL(v);
    return true;
  } catch {
    return false;
  }
}

export interface AiProfileInput {
  id: string;
  name: string;
  provider: "ollama" | "openai-compatible";
  purpose: "all" | "sast" | "insights" | "central";
  baseUrl: string;
  model: string;
  availableModels?: string[];
  apiKey?: string;
  isDefault?: boolean;
  enabled?: boolean;
}

export interface AzureSettingsInput {
  deploymentType?: "cloud" | "server";
  instanceUrl: string;
  azureCollection: string;
  pat?: string;
  username?: string;
  defaultProject?: string;
  defaultRepository?: string;
  reportTitle?: string;
  ignoreTlsErrors?: boolean;
}

export interface ConnectorUpdate {
  enabled?: boolean;
  baseUrl?: string;
  apiKey?: string;
  ignoreTlsErrors?: boolean;
  timeoutMs?: number;
  notes?: string;
  aiProfiles?: AiProfileInput[];
  azureSettings?: AzureSettingsInput;
}

function validateAiProfileInput(
  raw: unknown,
  idx: number,
  issues: Issue[],
): AiProfileInput | null {
  if (!isRecord(raw)) {
    issues.push({
      path: ["aiProfiles", String(idx)],
      message: "perfil inválido",
    });
    return null;
  }
  const o = raw;
  const startCount = issues.length;

  if (typeof o.id !== "string" || o.id.length < 1 || o.id.length > 64) {
    issues.push({
      path: ["aiProfiles", String(idx), "id"],
      message: "id inválido (1..64)",
    });
  }
  if (typeof o.name !== "string" || o.name.length < 1 || o.name.length > 120) {
    issues.push({
      path: ["aiProfiles", String(idx), "name"],
      message: "name inválido (1..120)",
    });
  }
  if (o.provider !== "ollama" && o.provider !== "openai-compatible") {
    issues.push({
      path: ["aiProfiles", String(idx), "provider"],
      message: "provider inválido",
    });
  }
  if (
    o.purpose !== "all" &&
    o.purpose !== "sast" &&
    o.purpose !== "insights" &&
    o.purpose !== "central"
  ) {
    issues.push({
      path: ["aiProfiles", String(idx), "purpose"],
      message: "purpose inválido",
    });
  }
  const id = typeof o.id === "string" ? o.id : "";
  const name = typeof o.name === "string" ? o.name : "";
  const provider: AiProfileInput["provider"] =
    o.provider === "openai-compatible" ? o.provider : "ollama";
  const purpose: AiProfileInput["purpose"] =
    o.purpose === "sast" ||
    o.purpose === "insights" ||
    o.purpose === "central"
      ? o.purpose
      : "all";
  const baseUrl = typeof o.baseUrl === "string" ? o.baseUrl : "";
  const model = typeof o.model === "string" ? o.model : "";
  if (
    typeof o.baseUrl !== "string" ||
    o.baseUrl.length > 500 ||
    !isValidUrl(o.baseUrl)
  ) {
    issues.push({
      path: ["aiProfiles", String(idx), "baseUrl"],
      message: "baseUrl inválida",
    });
  }
  if (
    typeof o.model !== "string" ||
    o.model.length < 1 ||
    o.model.length > 150
  ) {
    issues.push({
      path: ["aiProfiles", String(idx), "model"],
      message: "model inválido",
    });
  }

  let availableModels: string[] | undefined;
  if (o.availableModels !== undefined) {
    if (
      !Array.isArray(o.availableModels) ||
      o.availableModels.length > 50 ||
      !o.availableModels.every(
        (m) => typeof m === "string" && m.length >= 1 && m.length <= 150,
      )
    ) {
      issues.push({
        path: ["aiProfiles", String(idx), "availableModels"],
        message: "availableModels inválido",
      });
    } else {
      availableModels = o.availableModels.filter(
        (model): model is string => typeof model === "string",
      );
    }
  }

  let apiKey: string | undefined;
  if (o.apiKey !== undefined) {
    if (typeof o.apiKey === "string" && o.apiKey.length <= 1000) {
      apiKey = o.apiKey;
    } else {
      issues.push({
        path: ["aiProfiles", String(idx), "apiKey"],
        message: "apiKey inválida",
      });
    }
  }

  let isDefault: boolean | undefined;
  if (o.isDefault !== undefined) {
    if (typeof o.isDefault === "boolean") isDefault = o.isDefault;
    else
      issues.push({
        path: ["aiProfiles", String(idx), "isDefault"],
        message: "isDefault deve ser booleano",
      });
  }

  let enabled: boolean | undefined;
  if (o.enabled !== undefined) {
    if (typeof o.enabled === "boolean") enabled = o.enabled;
    else
      issues.push({
        path: ["aiProfiles", String(idx), "enabled"],
        message: "enabled deve ser booleano",
      });
  }

  if (issues.length > startCount) return null;

  const result: AiProfileInput = {
    id,
    name,
    provider,
    purpose,
    baseUrl,
    model,
  };
  if (availableModels) result.availableModels = availableModels;
  if (apiKey !== undefined) result.apiKey = apiKey;
  if (isDefault !== undefined) result.isDefault = isDefault;
  if (enabled !== undefined) result.enabled = enabled;
  return result;
}

function validateAzureSettingsInput(
  raw: unknown,
  issues: Issue[],
): AzureSettingsInput | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    issues.push({ path: ["azureSettings"], message: "azureSettings inválido" });
    return undefined;
  }
  const o = raw;
  const startCount = issues.length;

  let deploymentType: "cloud" | "server" | undefined;
  if (o.deploymentType !== undefined) {
    if (o.deploymentType === "cloud" || o.deploymentType === "server") {
      deploymentType = o.deploymentType;
    } else {
      issues.push({
        path: ["azureSettings", "deploymentType"],
        message: "deploymentType inválido",
      });
    }
  }

  if (
    typeof o.instanceUrl !== "string" ||
    o.instanceUrl.length > 500 ||
    !isValidUrl(o.instanceUrl)
  ) {
    issues.push({
      path: ["azureSettings", "instanceUrl"],
      message: "instanceUrl inválida",
    });
  }
  const instanceUrl =
    typeof o.instanceUrl === "string" ? o.instanceUrl : "";
  const azureCollection =
    typeof o.azureCollection === "string" ? o.azureCollection : "";
  if (
    typeof o.azureCollection !== "string" ||
    o.azureCollection.length < 1 ||
    o.azureCollection.length > 120
  ) {
    issues.push({
      path: ["azureSettings", "azureCollection"],
      message: "azureCollection inválida (1..120)",
    });
  }

  let pat: string | undefined;
  if (o.pat !== undefined) {
    if (typeof o.pat === "string" && o.pat.length <= 1000) pat = o.pat;
    else
      issues.push({
        path: ["azureSettings", "pat"],
        message: "pat inválido",
      });
  }

  const strField = (
    key: "username" | "defaultProject" | "defaultRepository" | "reportTitle",
    max: number,
  ): string | undefined => {
    const v = o[key];
    if (v === undefined) return undefined;
    if (typeof v === "string" && v.length <= max) return v;
    issues.push({ path: ["azureSettings", key], message: `${key} inválido` });
    return undefined;
  };

  const username = strField("username", 120);
  const defaultProject = strField("defaultProject", 120);
  const defaultRepository = strField("defaultRepository", 120);
  const reportTitle = strField("reportTitle", 200);

  let ignoreTlsErrors: boolean | undefined;
  if (o.ignoreTlsErrors !== undefined) {
    if (typeof o.ignoreTlsErrors === "boolean")
      ignoreTlsErrors = o.ignoreTlsErrors;
    else
      issues.push({
        path: ["azureSettings", "ignoreTlsErrors"],
        message: "ignoreTlsErrors deve ser booleano",
      });
  }

  if (issues.length > startCount) return undefined;

  const result: AzureSettingsInput = {
    instanceUrl,
    azureCollection,
  };
  if (deploymentType) result.deploymentType = deploymentType;
  if (pat !== undefined) result.pat = pat;
  if (username !== undefined) result.username = username;
  if (defaultProject !== undefined) result.defaultProject = defaultProject;
  if (defaultRepository !== undefined)
    result.defaultRepository = defaultRepository;
  if (reportTitle !== undefined) result.reportTitle = reportTitle;
  if (ignoreTlsErrors !== undefined) result.ignoreTlsErrors = ignoreTlsErrors;
  return result;
}

function validateConnectorUpdate(
  input: unknown,
): ValidationResult<ConnectorUpdate> {
  if (!isRecord(input)) {
    return fail([{ path: [], message: "Payload inválido" }]);
  }
  const o = input;
  const issues: Issue[] = [];
  const data: ConnectorUpdate = {};

  if (o.enabled !== undefined) {
    if (typeof o.enabled === "boolean") data.enabled = o.enabled;
    else
      issues.push({ path: ["enabled"], message: "enabled deve ser booleano" });
  }
  if (o.baseUrl !== undefined) {
    if (typeof o.baseUrl === "string" && o.baseUrl.length <= 500)
      data.baseUrl = o.baseUrl;
    else issues.push({ path: ["baseUrl"], message: "baseUrl inválida" });
  }
  if (o.apiKey !== undefined) {
    if (typeof o.apiKey === "string" && o.apiKey.length <= 1000)
      data.apiKey = o.apiKey;
    else issues.push({ path: ["apiKey"], message: "apiKey inválida" });
  }
  if (o.ignoreTlsErrors !== undefined) {
    if (typeof o.ignoreTlsErrors === "boolean")
      data.ignoreTlsErrors = o.ignoreTlsErrors;
    else
      issues.push({
        path: ["ignoreTlsErrors"],
        message: "ignoreTlsErrors deve ser booleano",
      });
  }
  if (o.timeoutMs !== undefined) {
    if (
      typeof o.timeoutMs === "number" &&
      Number.isInteger(o.timeoutMs) &&
      o.timeoutMs >= 1000 &&
      o.timeoutMs <= 600000
    ) {
      data.timeoutMs = o.timeoutMs;
    } else {
      issues.push({
        path: ["timeoutMs"],
        message: "timeoutMs deve ser inteiro (1000..600000)",
      });
    }
  }
  if (o.notes !== undefined) {
    if (typeof o.notes === "string" && o.notes.length <= 1000)
      data.notes = o.notes;
    else issues.push({ path: ["notes"], message: "notes inválido" });
  }
  if (o.aiProfiles !== undefined) {
    if (
      !Array.isArray(o.aiProfiles) ||
      o.aiProfiles.length < 1 ||
      o.aiProfiles.length > 15
    ) {
      issues.push({
        path: ["aiProfiles"],
        message: "aiProfiles deve ser array (1..15)",
      });
    } else {
      const profiles: AiProfileInput[] = [];
      o.aiProfiles.forEach((p, i) => {
        const v = validateAiProfileInput(p, i, issues);
        if (v) profiles.push(v);
      });
      data.aiProfiles = profiles;
    }
  }
  const azureSettings = validateAzureSettingsInput(o.azureSettings, issues);
  if (azureSettings) data.azureSettings = azureSettings;

  if (issues.length > 0) return fail(issues);
  return { success: true, data };
}

export const ConnectorUpdateSchema = createValidationSchema(validateConnectorUpdate);

export async function saveTenantConnectorConfig(
  tenantId: mongoose.Types.ObjectId,
  connectorId: string,
  rawPayload: unknown,
  updatedBy?: string,
): Promise<SanitizedConnectorConfig> {
  const parsed = validateConnectorUpdate(rawPayload);

  // Type guard explícito — não depende de narrowing automático
  if (isFail(parsed)) {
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
    const rawPreviousAzureSettings: unknown = tenant?.azureSettings;
    const prevAz = isRecord(rawPreviousAzureSettings)
      ? rawPreviousAzureSettings
      : {};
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

/**
 * Fallback universal para IA local (container 6 GB RAM).
 * Usado quando o tenant não tem perfil configurado OU quando o
 * Mongo/ConnectorConfig falha (DB fora, tenant recém-criado, etc.).
 */
function buildLocalFallbackProfile(reason?: string): ResolvedAiProfile {
  if (reason) {
    // warn (não error): é um fallback esperado, não uma falha fatal
    Sentry.captureException(
      `[resolveAiProfileForTenant] ${reason} — usando Ollama local (6 GB RAM)`,
      { level: "warning" },
    );
  }
  return {
    id: "local-6gb",
    name: "Ollama Local (fallback)",
    provider: "ollama",
    baseUrl: DEFAULT_OLLAMA_BASE.replace(/\/+$/, ""),
    model: DEFAULT_OLLAMA_MODEL,
    apiKey: "",
  };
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
    } catch (err) {
      // Fallback para Ollama local de 6 GB RAM.
      // Motivos comuns: DB indisponível, coleção ausente, tenant recém-criado,
      // timeout de conexão, decriptação de apiKey corrompida.
      const msg = err instanceof Error ? err.message : String(err);
      return buildLocalFallbackProfile(
        `falha ao carregar perfil de IA (${msg})`,
      );
    }
  }

  // Sem tenantId (ex.: contexto global/bootstrap) — usa Ollama local
  return buildLocalFallbackProfile();
}
