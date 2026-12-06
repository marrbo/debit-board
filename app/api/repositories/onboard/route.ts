import { type NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { z } from "zod";
import { connectToDatabase } from "@/lib/mongodb";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { Project } from "@/models/Project";
import { Repository } from "@/models/Repository";
import { validateHttpUrl } from "@/lib/scan-context";

const OnboardRepositorySchema = z.object({
  projectId: z.string().min(1, "projectId é obrigatório"),
  name: z.string().trim().min(1, "Nome do repositório é obrigatório").max(160),
  remoteUrl: z.string().trim().optional(),
  defaultBranch: z.string().trim().min(1).default("main"),
  scanTargetBaseUrl: z.string().trim().optional().nullable(),
  dastIgnoreSsl: z.boolean().optional(),
  provider: z.enum(["azure-devops", "github", "gitlab"]).default("azure-devops"),
});

/**
 * POST /api/repositories/onboard
 * Conecta/onboarda um repositório na hierarquia `Tenant > Team > Project > Repository`.
 */
export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const parsed = OnboardRepositorySchema.safeParse(body);
  if (!parsed.success) {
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
