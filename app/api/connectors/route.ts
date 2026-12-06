import { type NextRequest, NextResponse } from "next/server";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { listConnectorManifests, listScanners } from "@/lib/scanner/scanner-registry";
import { getTenantConnectorStatusMap } from "@/lib/connectors/connector-config-service";

/**
 * GET /api/connectors
 * Lista manifestos versionados de conectores/extensões e status de execução no Tenant.
 */
export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  const activeOrigins = new Set(listScanners().map((s) => s.origin));
  const statusMap = tenantId
    ? await getTenantConnectorStatusMap(tenantId)
    : {};

  const data = listConnectorManifests().map((manifest) => {
    const status = statusMap[manifest.id];
    return {
      ...manifest,
      installed: manifest.builtIn || activeOrigins.has(manifest.origin),
      enabled: status?.enabled ?? true,
      configured: status?.configured ?? false,
      profilesCount: status?.profilesCount,
    };
  });

  return NextResponse.json({
    tenantId: tenantId ? String(tenantId) : null,
    data,
  });
}
