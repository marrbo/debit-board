import mongoose, { Schema, type Model } from "mongoose";
import type { ICicdPolicy } from "@/types/ICicdPolicy";

const CicdPolicySchema = new Schema<ICicdPolicy>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      unique: true,
      index: true,
    },
    enabled: { type: Boolean, default: true },
    failOnSeverity: {
      type: String,
      enum: ["critical", "high", "medium", "low"],
      default: "high",
    },
    maxCritical: { type: Number, default: 0, min: 0 },
    maxHigh: { type: Number, default: 0, min: 0 },
    maxMedium: { type: Number, default: 10, min: 0 },
    minConfidence: { type: Number, default: 0.7, min: 0, max: 1 },
    postPrComment: { type: Boolean, default: true },
    webhookSecretHash: { type: String },
    updatedBy: { type: String },
  },
  { timestamps: true },
);

export const CicdPolicy: Model<ICicdPolicy> =
  mongoose.models.CicdPolicy ||
  mongoose.model<ICicdPolicy>("CicdPolicy", CicdPolicySchema);
