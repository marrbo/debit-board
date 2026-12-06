import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";

export interface IApmCorrelationRef {
  observationId?: string;
  source: "dast" | "sast" | "iast" | "sca";
  title: string;
  matchReason: string;
  confidence: number;
}

export interface IApmSignal extends Document {
  tenantId: Types.ObjectId;
  provider: "datadog" | "dynatrace";
  kind: "trace" | "log";
  signalId: string;
  service: string;
  project?: string;
  repository?: string;
  endpoint?: string;
  httpMethod?: string;
  statusCode?: number;
  severity: "low" | "medium" | "high" | "critical";
  message: string;
  stackTrace?: string;
  tags: string[];
  observedAt: Date;
  correlatedFindings: IApmCorrelationRef[];
  createdAt?: Date;
  updatedAt?: Date;
}

const ApmCorrelationRefSchema = new Schema<IApmCorrelationRef>(
  {
    observationId: { type: String },
    source: {
      type: String,
      enum: ["dast", "sast", "iast", "sca"],
      required: true,
    },
    title: { type: String, required: true },
    matchReason: { type: String, required: true },
    confidence: { type: Number, min: 0, max: 1, required: true },
  },
  { _id: false },
);

const ApmSignalSchema = new Schema<IApmSignal>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
    },
    provider: {
      type: String,
      enum: ["datadog", "dynatrace"],
      required: true,
      index: true,
    },
    kind: {
      type: String,
      enum: ["trace", "log"],
      required: true,
      index: true,
    },
    signalId: { type: String, required: true, trim: true },
    service: { type: String, required: true, trim: true, index: true },
    project: { type: String, trim: true },
    repository: { type: String, trim: true },
    endpoint: { type: String, trim: true },
    httpMethod: { type: String, trim: true },
    statusCode: { type: Number },
    severity: {
      type: String,
      enum: ["low", "medium", "high", "critical"],
      default: "medium",
      required: true,
    },
    message: { type: String, required: true },
    stackTrace: { type: String },
    tags: { type: [String], default: [] },
    observedAt: { type: Date, required: true, default: () => new Date() },
    correlatedFindings: { type: [ApmCorrelationRefSchema], default: [] },
  },
  { timestamps: true, versionKey: false },
);

ApmSignalSchema.index({ tenantId: 1, provider: 1, signalId: 1 }, { unique: true });
ApmSignalSchema.index({ tenantId: 1, service: 1, observedAt: -1 });

export const ApmSignal: Model<IApmSignal> =
  mongoose.models.ApmSignal || mongoose.model<IApmSignal>("ApmSignal", ApmSignalSchema);
