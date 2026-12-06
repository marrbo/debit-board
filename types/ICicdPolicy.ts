import type { Document, Types } from "mongoose";

export type BreakBuildSeverity = "critical" | "high" | "medium" | "low";

export interface ICicdPolicy extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  enabled: boolean;
  failOnSeverity: BreakBuildSeverity;
  maxCritical: number;
  maxHigh: number;
  maxMedium: number;
  minConfidence: number;
  postPrComment: boolean;
  webhookSecretHash?: string;
  updatedBy?: string;
  createdAt: Date;
  updatedAt: Date;
}
