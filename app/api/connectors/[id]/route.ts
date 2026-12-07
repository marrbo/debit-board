import { type NextRequest, NextResponse } from "next/server";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import {
  getTenantConnectorConfig,
  saveTenantConnectorConfig,
} from "@/lib/connectors/connector-config-service";
import { CONNECTOR_MANIFESTS } from "@/lib/connectors/connector-manifest";

/**
 * GET /api/connectors/[id]
 * Retorna configuração sanitizada (sem expor segredos) do conector no Tenant ativo.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json(
      { error: "tenantId é obrigatório" },
      { status: 400 },
    );
  }

  const { id } = await context.params;
  const manifest = CONNECTOR_MANIFESTS.find((m) => m.id === id);
  if (!manifest) {
    return NextResponse.json(
      { error: "Conector não encontrado" },
      { status: 404 },
    );
  }

  const data = await getTenantConnectorConfig(tenantId, id);
  return NextResponse.json({ data });
}

/**
 * PUT /api/connectors/[id]
 * Salva configuração do conector no Tenant ativo (credenciais criptografadas via AES-256-GCM).
 */
export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  if (!auth.user.isAdmin && auth.user.role !== "admin") {
    return NextResponse.json(
      { error: "Apenas administradores podem alterar configurações de conectores." },
      { status: 403 },
    );
  }

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json(
      { error: "tenantId é obrigatório" },
      { status: 400 },
    );
  }

  const { id } = await context.params;
  const manifest = CONNECTOR_MANIFESTS.find((m) => m.id === id);
  if (!manifest) {
    return NextResponse.json(
      { error: "Conector não encontrado" },
      { status: 404 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Payload JSON inválido" },
      { status: 400 },
    );
  }

  try {
    const data = await saveTenantConnectorConfig(
      tenantId,
      id,
      body,
      auth.user.email ?? auth.user.sub,
    );
    return NextResponse.json({ success: true, data });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Erro ao salvar configuração",
      },
      { status: 400 },
    );
  }
}
