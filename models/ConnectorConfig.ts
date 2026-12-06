import mongoose, { Schema, type Model, type Types } from "mongoose";

export type AiProfileProvider = "ollama" | "openai-compatible";
export type AiProfilePurpose = "all" | "sast" | "insights" | "central";

export interface IAiProfile {
  id: string;
  name: string;
  provider: AiProfileProvider;
  purpose: AiProfilePurpose;
  baseUrl: string;
  model: string;
  availableModels: string[];
  apiKeyEncrypted?: string;
  isDefault: boolean;
  enabled: boolean;
}

export interface IConnectorConfig {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  connectorId: string;
  enabled: boolean;
  baseUrl?: string;
  apiKeyEncrypted?: string;
  ignoreTlsErrors?: boolean;
  timeoutMs?: number;
  notes?: string;
  aiProfiles: IAiProfile[];
  updatedBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

const AiProfileSchema = new Schema<IAiProfile>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    provider: {
      type: String,
      enum: ["ollama", "openai-compatible"],
      default: "ollama",
    },
    purpose: {
      type: String,
      enum: ["all", "sast", "insights", "central"],
      default: "all",
    },
    baseUrl: { type: String, required: true },
    model: { type: String, required: true },
    availableModels: { type: [String], default: [] },
    apiKeyEncrypted: { type: String },
    isDefault: { type: Boolean, default: false },
    enabled: { type: Boolean, default: true },
  },
  { _id: false },
);

const ConnectorConfigSchema = new Schema<IConnectorConfig>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true },
    connectorId: { type: String, required: true },
    enabled: { type: Boolean, default: true },
    baseUrl: { type: String },
    apiKeyEncrypted: { type: String },
    ignoreTlsErrors: { type: Boolean, default: false },
    timeoutMs: { type: Number },
    notes: { type: String },
    aiProfiles: { type: [AiProfileSchema], default: [] },
    updatedBy: { type: String },
  },
  { timestamps: true },
);

ConnectorConfigSchema.index({ tenantId: 1, connectorId: 1 }, { unique: true });

export const ConnectorConfig: Model<IConnectorConfig> =
  mongoose.models.ConnectorConfig ||
  mongoose.model<IConnectorConfig>("ConnectorConfig", ConnectorConfigSchema);
