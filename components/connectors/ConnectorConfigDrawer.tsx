"use client";

import { useEffect, useState } from "react";
import {
  Save,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  KeyRound,
  Cpu,
  ShieldCheck,
} from "lucide-react";
import Drawer from "@/components/Drawer";
import type { ConnectorManifest } from "@/lib/connectors/connector-manifest";
import type {
  SanitizedAiProfile,
  SanitizedAzureConfig,
  SanitizedConnectorConfig,
} from "@/lib/connectors/connector-config-service";

interface ConnectorConfigDrawerProps {
  connector: ConnectorManifest | null;
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
}

interface EditableAiProfile extends SanitizedAiProfile {
  apiKeyInput: string;
}

const DEFAULT_AZURE: SanitizedAzureConfig = {
  deploymentType: "server",
  instanceUrl: "",
  azureCollection: "DefaultCollection",
  username: "",
  defaultProject: "",
  defaultRepository: "",
  reportTitle: "",
  ignoreTlsErrors: false,
  hasPat: false,
  patMasked: "",
};

export default function ConnectorConfigDrawer({
  connector,
  isOpen,
  onClose,
  onSaved,
}: ConnectorConfigDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    msg: string;
  } | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiKeyMasked, setApiKeyMasked] = useState("");
  const [hasApiKey, setHasApiKey] = useState(false);
  const [ignoreTlsErrors, setIgnoreTlsErrors] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState<number>(60000);
  const [notes, setNotes] = useState("");

  // Azure DevOps
  const [azure, setAzure] = useState<SanitizedAzureConfig>(DEFAULT_AZURE);
  const [azurePatInput, setAzurePatInput] = useState("");

  // AI Multi-profile
  const [aiProfiles, setAiProfiles] = useState<EditableAiProfile[]>([]);
  const [newModelInputs, setNewModelInputs] = useState<Record<string, string>>(
    {},
  );

  useEffect(() => {
    if (!isOpen || !connector) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setFeedback(null);
      setApiKeyInput("");
      setAzurePatInput("");
      try {
        const r = await fetch(
          `/api/connectors/${encodeURIComponent(connector.id)}`,
        );
        const json = await r.json();
        if (cancelled || !json?.data) return;
        const cfg = json.data as SanitizedConnectorConfig;
        setEnabled(cfg.enabled);
        setBaseUrl(cfg.baseUrl || "");
        setHasApiKey(cfg.hasApiKey);
        setApiKeyMasked(cfg.apiKeyMasked || "");
        setIgnoreTlsErrors(Boolean(cfg.ignoreTlsErrors));
        setTimeoutMs(cfg.timeoutMs ?? 60000);
        setNotes(cfg.notes || "");
        if (cfg.azureSettings) {
          setAzure(cfg.azureSettings);
        } else {
          setAzure(DEFAULT_AZURE);
        }
        if (cfg.aiProfiles) {
          setAiProfiles(
            cfg.aiProfiles.map((p) => ({
              ...p,
              apiKeyInput: "",
            })),
          );
        } else {
          setAiProfiles([]);
        }
      } catch {
        if (!cancelled) {
          setFeedback({
            type: "err",
            msg: "Falha ao carregar configuração do conector.",
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [isOpen, connector]);

  const handleAddAiProfile = () => {
    const idx = aiProfiles.length + 1;
    setAiProfiles((prev) => [
      ...prev,
      {
        id: `profile-${Date.now().toString(36)}`,
        name: `Perfil OpenAI #${idx}`,
        provider: "openai-compatible",
        purpose: "insights",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        availableModels: ["gpt-4o-mini", "gpt-4o"],
        hasApiKey: false,
        apiKeyMasked: "",
        apiKeyInput: "",
        isDefault: prev.length === 0,
        enabled: true,
      },
    ]);
  };

  const handleRemoveAiProfile = (id: string) => {
    setAiProfiles((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((p) => p.id !== id);
      if (!next.some((p) => p.isDefault) && next[0]) {
        next[0] = { ...next[0], isDefault: true };
      }
      return next;
    });
  };

  const handleRegisterModel = (profileId: string) => {
    const modelName = (newModelInputs[profileId] || "").trim();
    if (!modelName) return;
    setAiProfiles((prev) =>
      prev.map((p) => {
        if (p.id !== profileId) return p;
        const models = Array.from(new Set([...p.availableModels, modelName]));
        return { ...p, availableModels: models, model: modelName };
      }),
    );
    setNewModelInputs((prev) => ({ ...prev, [profileId]: "" }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connector) return;
    setSaving(true);
    setFeedback(null);

    const payload: Record<string, unknown> = { enabled };

    if (connector.id === "azure-search-code") {
      payload.azureSettings = {
        deploymentType: azure.deploymentType,
        instanceUrl: azure.instanceUrl,
        azureCollection: azure.azureCollection,
        pat: azurePatInput || undefined,
        username: azure.username,
        defaultProject: azure.defaultProject,
        defaultRepository: azure.defaultRepository,
        reportTitle: azure.reportTitle,
        ignoreTlsErrors: azure.ignoreTlsErrors,
      };
    } else if (connector.id === "ai-sast") {
      payload.aiProfiles = aiProfiles.map((p) => ({
        id: p.id,
        name: p.name,
        provider: p.provider,
        purpose: p.purpose,
        baseUrl: p.baseUrl,
        model: p.model,
        availableModels: p.availableModels,
        apiKey: p.apiKeyInput || undefined,
        isDefault: p.isDefault,
        enabled: p.enabled,
      }));
    } else {
      payload.baseUrl = baseUrl;
      payload.ignoreTlsErrors = ignoreTlsErrors;
      if (apiKeyInput.trim()) payload.apiKey = apiKeyInput.trim();
      if (connector.id === "owasp-zap") {
        payload.timeoutMs = timeoutMs;
      } else {
        payload.notes = notes;
      }
    }

    try {
      const res = await fetch(
        `/api/connectors/${encodeURIComponent(connector.id)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: "err",
          msg: data?.error || "Erro ao salvar configuração.",
        });
      } else {
        setFeedback({
          type: "ok",
          msg: "Configuração salva no contexto do Tenant ativo.",
        });
        setApiKeyInput("");
        setAzurePatInput("");
        onSaved();
      }
    } catch {
      setFeedback({ type: "err", msg: "Erro de rede ao salvar configuração." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="2xl"
      title={connector ? `Configurar ${connector.name}` : "Configurar Conector"}
      subtitle={
        connector
          ? `${connector.vendor} · v${connector.version} · Escopo do Tenant ativo`
          : undefined
      }
    >
      <div className="p-6 text-body">
        {loading ? (
          <p className="text-xs font-mono text-muted">
            Carregando parâmetros do conector...
          </p>
        ) : (
          <form onSubmit={handleSave} className="space-y-5">
            <div className="flex items-center justify-between rounded-lg border border-border bg-surface p-3">
              <div>
                <p className="text-xs font-semibold text-heading">
                  Conector habilitado no Tenant
                </p>
                <p className="text-[11px] text-muted">
                  Credenciais protegidas com criptografia AES-256-GCM (FIPS
                  140-3).
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-heading cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="rounded border-border"
                />
                <span>{enabled ? "Ativo" : "Inativo"}</span>
              </label>
            </div>

            {connector?.id === "azure-search-code" && (
              <div className="space-y-4">
                <div>
                  <label className="block text-[11px] font-mono text-muted mb-1.5">
                    Tipo de Ambiente Azure DevOps
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setAzure((a) => ({
                          ...a,
                          deploymentType: "cloud",
                        }))
                      }
                      className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                        azure.deploymentType === "cloud"
                          ? "border-brand bg-brand/10 text-heading font-semibold"
                          : "border-border bg-elevated text-muted hover:text-heading"
                      }`}
                    >
                      Azure Cloud
                      <span className="block text-[10px] font-normal text-muted">
                        dev.azure.com / almsearch.dev.azure.com
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAzure((a) => ({
                          ...a,
                          deploymentType: "server",
                        }))
                      }
                      className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                        azure.deploymentType !== "cloud"
                          ? "border-brand bg-brand/10 text-heading font-semibold"
                          : "border-border bg-elevated text-muted hover:text-heading"
                      }`}
                    >
                      Azure Server (On-Premises)
                      <span className="block text-[10px] font-normal text-muted">
                        Instância local / TFS
                      </span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-mono text-muted mb-1">
                      URL da Instância Azure DevOps
                    </label>
                    <input
                      type="url"
                      required
                      value={azure.instanceUrl}
                      onChange={(e) =>
                        setAzure((a) => ({ ...a, instanceUrl: e.target.value }))
                      }
                      placeholder={
                        azure.deploymentType === "cloud"
                          ? "https://dev.azure.com"
                          : "https://tfs.empresa.com"
                      }
                      className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-mono text-muted mb-1">
                      {azure.deploymentType === "cloud"
                        ? "Organization"
                        : "Coleção"}
                    </label>
                    <input
                      type="text"
                      required
                      value={azure.azureCollection}
                      onChange={(e) =>
                        setAzure((a) => ({
                          ...a,
                          azureCollection: e.target.value,
                        }))
                      }
                      placeholder={
                        azure.deploymentType === "cloud"
                          ? "minha-organizacao"
                          : "DefaultCollection"
                      }
                      className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-mono text-muted mb-1">
                    Personal Access Token (PAT){" "}
                    {azure.hasPat && (
                      <span className="text-success">
                        (salvo: {azure.patMasked})
                      </span>
                    )}
                  </label>
                  <input
                    type="password"
                    value={azurePatInput}
                    onChange={(e) => setAzurePatInput(e.target.value)}
                    placeholder={
                      azure.hasPat
                        ? "Deixe em branco para manter o PAT atual"
                        : "Cole o PAT do Azure DevOps"
                    }
                    className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-mono text-muted mb-1">
                      Usuário (opcional)
                    </label>
                    <input
                      type="text"
                      value={azure.username}
                      onChange={(e) =>
                        setAzure((a) => ({ ...a, username: e.target.value }))
                      }
                      className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-mono text-muted mb-1">
                      Título do Relatório
                    </label>
                    <input
                      type="text"
                      value={azure.reportTitle}
                      onChange={(e) =>
                        setAzure((a) => ({ ...a, reportTitle: e.target.value }))
                      }
                      className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-mono text-muted mb-1">
                      Projeto Padrão
                    </label>
                    <input
                      type="text"
                      value={azure.defaultProject}
                      onChange={(e) =>
                        setAzure((a) => ({
                          ...a,
                          defaultProject: e.target.value,
                        }))
                      }
                      className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-mono text-muted mb-1">
                      Repositório Padrão
                    </label>
                    <input
                      type="text"
                      value={azure.defaultRepository}
                      onChange={(e) =>
                        setAzure((a) => ({
                          ...a,
                          defaultRepository: e.target.value,
                        }))
                      }
                      className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                    />
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-heading cursor-pointer">
                  <input
                    type="checkbox"
                    checked={azure.ignoreTlsErrors}
                    onChange={(e) =>
                      setAzure((a) => ({
                        ...a,
                        ignoreTlsErrors: e.target.checked,
                      }))
                    }
                    className="rounded border-border"
                  />
                  <span>Ignorar erros de certificado TLS/SSL interno</span>
                </label>
              </div>
            )}

            {connector?.id === "ai-sast" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-semibold text-heading flex items-center gap-1.5">
                      <Cpu className="w-4 h-4 text-brand" />
                      Perfis de IA do Tenant (Local 6 GB RAM & Padrão OpenAI)
                    </h3>
                    <p className="text-[11px] text-muted">
                      Configure instâncias dedicadas para SAST, Insights ou IA
                      Central.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddAiProfile}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-brand/15 text-brand hover:bg-brand/25 text-xs font-medium transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Novo Perfil
                  </button>
                </div>

                <div className="space-y-3">
                  {aiProfiles.map((profile) => (
                    <div
                      key={profile.id}
                      className="rounded-xl border border-border bg-surface p-4 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="text"
                          value={profile.name}
                          onChange={(e) =>
                            setAiProfiles((prev) =>
                              prev.map((p) =>
                                p.id === profile.id
                                  ? { ...p, name: e.target.value }
                                  : p,
                              ),
                            )
                          }
                          className="text-xs font-semibold text-heading bg-elevated border border-border rounded px-2.5 py-1 flex-1"
                          placeholder="Nome do perfil"
                          required
                        />

                        <label className="inline-flex items-center gap-1 text-[11px] text-muted cursor-pointer">
                          <input
                            type="radio"
                            name="defaultAiProfile"
                            checked={profile.isDefault}
                            onChange={() =>
                              setAiProfiles((prev) =>
                                prev.map((p) => ({
                                  ...p,
                                  isDefault: p.id === profile.id,
                                })),
                              )
                            }
                          />
                          Padrão
                        </label>

                        {aiProfiles.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveAiProfile(profile.id)}
                            className="p-1 text-muted hover:text-danger transition-colors"
                            title="Remover perfil"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-mono text-muted mb-1">
                            Provedor / Protocolo
                          </label>
                          <select
                            value={profile.provider}
                            onChange={(e) =>
                              setAiProfiles((prev) =>
                                prev.map((p) =>
                                  p.id === profile.id
                                    ? {
                                        ...p,
                                        provider: e.target.value as
                                          | "ollama"
                                          | "openai-compatible",
                                      }
                                    : p,
                                ),
                              )
                            }
                            className="w-full rounded-lg border border-border bg-elevated px-2.5 py-1.5 text-xs text-heading"
                          >
                            <option value="ollama">Ollama Local</option>
                            <option value="openai-compatible">
                              Padrão OpenAI (/v1/chat/completions)
                            </option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-mono text-muted mb-1">
                            Finalidade / Escopo
                          </label>
                          <select
                            value={profile.purpose}
                            onChange={(e) =>
                              setAiProfiles((prev) =>
                                prev.map((p) =>
                                  p.id === profile.id
                                    ? {
                                        ...p,
                                        purpose: e.target.value as
                                          | "all"
                                          | "sast"
                                          | "insights"
                                          | "central",
                                      }
                                    : p,
                                ),
                              )
                            }
                            className="w-full rounded-lg border border-border bg-elevated px-2.5 py-1.5 text-xs text-heading"
                          >
                            <option value="all">Todos os Módulos</option>
                            <option value="sast">AI SAST</option>
                            <option value="insights">Insights</option>
                            <option value="central">Modal de IA Central</option>
                          </select>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-mono text-muted mb-1">
                          Endpoint / Base URL
                        </label>
                        <input
                          type="url"
                          required
                          value={profile.baseUrl}
                          onChange={(e) =>
                            setAiProfiles((prev) =>
                              prev.map((p) =>
                                p.id === profile.id
                                  ? { ...p, baseUrl: e.target.value }
                                  : p,
                              ),
                            )
                          }
                          placeholder={
                            profile.provider === "ollama"
                              ? "http://localhost:11434"
                              : "https://api.openai.com/v1"
                          }
                          className="w-full rounded-lg border border-border bg-elevated px-3 py-1.5 text-xs text-heading"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-mono text-muted mb-1">
                            Modelo Selecionado
                          </label>
                          <select
                            value={profile.model}
                            onChange={(e) =>
                              setAiProfiles((prev) =>
                                prev.map((p) =>
                                  p.id === profile.id
                                    ? { ...p, model: e.target.value }
                                    : p,
                                ),
                              )
                            }
                            className="w-full rounded-lg border border-border bg-elevated px-2.5 py-1.5 text-xs text-heading"
                          >
                            {profile.availableModels.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-mono text-muted mb-1">
                            Cadastrar Novo Modelo
                          </label>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              value={newModelInputs[profile.id] || ""}
                              onChange={(e) =>
                                setNewModelInputs((prev) => ({
                                  ...prev,
                                  [profile.id]: e.target.value,
                                }))
                              }
                              placeholder="ex: gpt-4o ou qwen3.5:4b"
                              className="flex-1 rounded-lg border border-border bg-elevated px-2.5 py-1.5 text-xs text-heading"
                            />
                            <button
                              type="button"
                              onClick={() => handleRegisterModel(profile.id)}
                              className="px-2.5 py-1.5 rounded-lg bg-elevated border border-border text-xs text-heading hover:border-brand transition-colors"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-mono text-muted mb-1">
                          Chave / Token de API{" "}
                          {profile.hasApiKey && (
                            <span className="text-success">
                              (salva: {profile.apiKeyMasked})
                            </span>
                          )}
                        </label>
                        <input
                          type="password"
                          value={profile.apiKeyInput}
                          onChange={(e) =>
                            setAiProfiles((prev) =>
                              prev.map((p) =>
                                p.id === profile.id
                                  ? { ...p, apiKeyInput: e.target.value }
                                  : p,
                              ),
                            )
                          }
                          placeholder={
                            profile.provider === "ollama"
                              ? "Opcional para Ollama local"
                              : profile.hasApiKey
                                ? "Deixe em branco para manter a chave atual"
                                : "sk-..."
                          }
                          className="w-full rounded-lg border border-border bg-elevated px-3 py-1.5 text-xs text-heading"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {connector &&
              connector.id !== "azure-search-code" &&
              connector.id !== "ai-sast" && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-[11px] font-mono text-muted mb-1">
                      Endpoint / Base URL
                    </label>
                    <input
                      type="url"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder={
                        connector.id === "owasp-zap"
                          ? "http://debitboard-zap:8090"
                          : "https://api.exemplo.com"
                      }
                      className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-mono text-muted mb-1 flex items-center gap-1">
                      <KeyRound className="w-3.5 h-3.5" />
                      API Key / Token{" "}
                      {hasApiKey && (
                        <span className="text-success">
                          (salva: {apiKeyMasked})
                        </span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder={
                        hasApiKey
                          ? "Deixe em branco para manter a credencial atual"
                          : "Informe a chave de API do conector"
                      }
                      className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                    />
                  </div>

                  {connector.id === "owasp-zap" ? (
                    <div>
                      <label className="block text-[11px] font-mono text-muted mb-1">
                        Timeout de Scan (ms)
                      </label>
                      <input
                        type="number"
                        min={1000}
                        max={600000}
                        value={timeoutMs}
                        onChange={(e) =>
                          setTimeoutMs(Number(e.target.value) || 60000)
                        }
                        className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[11px] font-mono text-muted mb-1">
                        Observações / Escopo
                      </label>
                      <input
                        type="text"
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Ex: organização, tags ou projeto vinculado"
                        className="w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs text-heading"
                      />
                    </div>
                  )}

                  <label className="inline-flex items-center gap-2 text-xs text-heading cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ignoreTlsErrors}
                      onChange={(e) => setIgnoreTlsErrors(e.target.checked)}
                      className="rounded border-border"
                    />
                    <span>Ignorar erros TLS/SSL em ambiente interno</span>
                  </label>
                </div>
              )}

            {feedback && (
              <div
                className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs ${
                  feedback.type === "ok"
                    ? "bg-success/15 text-success"
                    : "bg-danger/15 text-danger"
                }`}
              >
                {feedback.type === "ok" ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{feedback.msg}</span>
              </div>
            )}

            <div className="flex items-center justify-between pt-3 border-t border-border">
              <span className="inline-flex items-center gap-1 text-[11px] font-mono text-muted">
                <ShieldCheck className="w-3.5 h-3.5 text-brand" />
                ISO 27001 · FIPS 140-3
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-2 rounded-lg border border-border text-xs text-muted hover:text-heading transition-colors"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand/90 disabled:opacity-50 transition-colors"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? "Salvando..." : "Salvar Configuração"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </Drawer>
  );
}
