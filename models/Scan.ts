import type { IScan } from "@/types/IScan";
import type { Model } from "mongoose";
import mongoose, { Schema } from "mongoose";

export function buildScanId(
  id: mongoose.Types.ObjectId | string,
  date: Date = new Date(),
): string {
  const yyyymmdd = date.toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = String(id).slice(-6).toUpperCase();
  return `SCAN-${yyyymmdd}-${suffix}`;
}

const ScanSchema = new Schema<IScan>(
  {
    tenantId: { type: Schema.Types.ObjectId, required: true, ref: "Tenant", index: true },
    scanId: {
      type: String,
      required: true,
      index: true,
      trim: true,
      match: /^SCAN-\d{8}-[A-Z0-9]{6}$/,
      default: function (this: { _id?: mongoose.Types.ObjectId; scanDate?: Date }) {
        const oid = this._id ?? new mongoose.Types.ObjectId();
        this._id = oid;
        return buildScanId(oid, this.scanDate ?? new Date());
      },
    },

    type: { type: String, enum: ["sast", "dast", "sca", "container", "iast"], required: true, index: true },
    origin: {
      type: String,
      enum: ["azure-search-code", "sonarqube", "trivy", "dependency-track", "snyk", "zap"],
      required: true,
      index: true,
    },

    scanDate: { type: Date, default: Date.now, index: true },
    completedAt: Date,
    status: {
      type: String,
      enum: ["pending", "running", "completed", "failed", "cancelled"],
      default: "pending",
      index: true,
    },

    // SAST
    totalOccurrences: { type: Number, default: 0 },
    patternCount: { type: Number, default: 0 },
    failedPatterns: { type: Number, default: 0 },
    riskScore: { type: Number, default: 0, min: 0, max: 100 },
    riskBand: { type: String, enum: ["minimal", "low", "moderate", "high", "critical"], default: "minimal" },
    profileId: { type: Schema.Types.ObjectId, ref: "ScanProfile", default: null },
    profileName: { type: String, default: null },
    rerunOfScanId: { type: Schema.Types.ObjectId, ref: "Scan", default: null },
    summary: [{ _id: false, azureCollection: String, project: String, repository: String, occurrences: Number }],

    // Escopo organizacional (Time > Projeto > Repositório)
    teamId: { type: Schema.Types.ObjectId, ref: "Team", default: null, index: true },
    teamName: { type: String, default: null },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", default: null, index: true },
    projectName: { type: String, default: null },
    repositoryId: { type: Schema.Types.ObjectId, ref: "Repository", default: null, index: true },
    repositoryName: { type: String, default: null },

    // DAST
    targetUrl: { type: String, required: false },
    ignoreSsl: { type: Boolean, default: false },

    // Progresso
    progress: {
      type: {
        completed: { type: Number, default: 0 },
        total: { type: Number, default: 0 },
        stage: { type: String, default: undefined },
        message: { type: String, default: undefined },
      },
      _id: false,
      default: undefined,
    },

    durationMs: { type: Number, default: null },
    errorMessage: String,
  },
  { timestamps: true, versionKey: false },
);

// Índices Otimizados
ScanSchema.index({ tenantId: 1, scanId: 1 }, { unique: true });
ScanSchema.index({ tenantId: 1, type: 1, scanDate: -1 });
ScanSchema.index({ tenantId: 1, origin: 1, scanDate: -1 });
ScanSchema.index({ tenantId: 1, repositoryId: 1, scanDate: -1 });

// Hook de geração do scanId antes da validação
ScanSchema.pre("validate", function () {
  if (this.scanId) return;
  const oid = this._id ?? new mongoose.Types.ObjectId();
  this._id = oid;
  this.scanId = buildScanId(oid, this.scanDate ?? new Date());
});

export const Scan: Model<IScan> =
  mongoose.models.Scan || mongoose.model<IScan>("Scan", ScanSchema);
