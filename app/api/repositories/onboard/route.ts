import { type NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { Project } from "@/models/Project";
import { Repository } from "@/models/Repository";
import { validateHttpUrl } from "@/lib/scan-context";
import {
  isRecord,
  isValidationFailure as isFail,
  readString,
  validationFailure as fail,
  type ValidationIssue as Issue,
  type ValidationResult,
} from "@/lib/validation/validation";

interface OnboardRepository {
  projectId: string;
  name: string;
  remoteUrl?: string;
  defaultBranch: string;
  scanTargetBaseUrl?: string | null;
  dastIgnoreSsl?: boolean;
  provider: "azure-devops" | "github" | "gitlab";
}

function validateOnboardRepository(
  input: unknown,
): ValidationResult<OnboardRepository> {
  if (!isRecord(input)) {
    return fail([{ path: [], message: "Payload inválido" }]);
  }
  const o = input;
  const issues: Issue[] = [];

  let projectId = "";
  if (typeof o.projectId !== "string" || o.projectId.length < 1) {
    issues.push({ path: ["projectId"], message: "projectId é obrigatório" });
  } else {
    projectId = o.projectId;
  }

  const name = readString(o.name, ["name"], issues, {
    required: true,
    minLength: 1,
    maxLength: 160,
    trim: true,
    message:
      typeof o.name === "string" && o.name.trim().length > 160
        ? "Nome do repositório muito longo"
        : "Nome do repositório é obrigatório",
  }) ?? "";

  let remoteUrl: string | undefined;
  if (o.remoteUrl !== undefined) {
    if (typeof o.remoteUrl === "string") remoteUrl = o.remoteUrl.trim();
    else
      issues.push({
        path: ["remoteUrl"],
        message: "remoteUrl deve ser string",
      });
  }

  let defaultBranch = "main";
  if (o.defaultBranch !== undefined) {
    if (typeof o.defaultBranch === "string") {
      const t = o.defaultBranch.trim();
      if (t.length < 1)
        issues.push({
          path: ["defaultBranch"],
          message: "defaultBranch inválido",
        });
      else defaultBranch = t;
    } else {
      issues.push({
        path: ["defaultBranch"],
        message: "defaultBranch deve ser string",
      });
    }
  }

  let scanTargetBaseUrl: string | null | undefined;
  if (o.scanTargetBaseUrl !== undefined) {
    if (o.scanTargetBaseUrl === null) scanTargetBaseUrl = null;
    else if (typeof o.scanTargetBaseUrl === "string")
      scanTargetBaseUrl = o.scanTargetBaseUrl.trim();
    else
      issues.push({
        path: ["scanTargetBaseUrl"],
        message: "scanTargetBaseUrl deve ser string ou null",
      });
  }

  let dastIgnoreSsl: boolean | undefined;
  if (o.dastIgnoreSsl !== undefined) {
    if (typeof o.dastIgnoreSsl === "boolean") dastIgnoreSsl = o.dastIgnoreSsl;
    else
      issues.push({
        path: ["dastIgnoreSsl"],
        message: "dastIgnoreSsl deve ser booleano",
      });
  }

  let provider: OnboardRepository["provider"] = "azure-devops";
  if (o.provider !== undefined) {
    if (
      o.provider === "azure-devops" ||
      o.provider === "github" ||
      o.provider === "gitlab"
    ) {
      provider = o.provider;
    } else {
      issues.push({ path: ["provider"], message: "provider inválido" });
    }
  }

  if (issues.length > 0) return fail(issues);

  const data: OnboardRepository = {
    projectId,
    name,
    defaultBranch,
    provider,
  };
  if (remoteUrl !== undefined) data.remoteUrl = remoteUrl;
  if (scanTargetBaseUrl !== undefined)
    data.scanTargetBaseUrl = scanTargetBaseUrl;
  if (dastIgnoreSsl !== undefined) data.dastIgnoreSsl = dastIgnoreSsl;

  return { success: true, data };
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const parsed = validateOnboardRepository(body);
  if (isFail(parsed)) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Payload inválido" },
      { status: 400 },
    );
  }

  const {
    projectId,
    name,
    remoteUrl,
    defaultBranch,
    scanTargetBaseUrl,
    dastIgnoreSsl,
    provider,
  } = parsed.data;

  let normalizedDastUrl: string | null = null;
  if (scanTargetBaseUrl) {
    const validated = validateHttpUrl(scanTargetBaseUrl);
    if (validated.ok === false) {
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }
    normalizedDastUrl = validated.url;
  }

  await connectToDatabase();

  const projectQuery = mongoose.Types.ObjectId.isValid(projectId)
    ? { _id: new mongoose.Types.ObjectId(projectId), tenantId }
    : { name: projectId, tenantId };

  const project = await Project.findOne(projectQuery).lean();
  if (!project) {
    return NextResponse.json(
      { error: "Projeto não encontrado neste Tenant." },
      { status: 404 },
    );
  }

  const existing = await Repository.findOne({
    tenantId,
    projectId: String(project._id),
    name,
  }).lean();
  if (existing) {
    return NextResponse.json(
      { error: "Repositório já conectado neste projeto." },
      { status: 409 },
    );
  }

  const generatedRepoId = `${provider}-${new mongoose.Types.ObjectId().toString()}`;
  const created = await Repository.create({
    tenantId,
    projectId: String(project._id),
    azureRepoId: generatedRepoId,
    name,
    url: remoteUrl || "",
    remoteUrl: remoteUrl || "",
    defaultBranch,
    ...(normalizedDastUrl ? { scanTargetBaseUrl: normalizedDastUrl } : {}),
    ...(dastIgnoreSsl !== undefined ? { dastIgnoreSsl } : {}),
  });

  return NextResponse.json({ repository: created }, { status: 201 });
}
