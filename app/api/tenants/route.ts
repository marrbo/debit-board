import { type NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { Tenant } from "@/models/Tenant";
import { Team } from "@/models/Team";
import { Project } from "@/models/Project";
import { Repository } from "@/models/Repository";

/**
 * GET /api/tenants
 * Retorna os tenants acessíveis ao usuário autenticado e os contadores
 * da hierarquia ASPM (`Tenant > Team > Project > Repository`).
 */
export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  await connectToDatabase();

  const effectiveTenantId = getAuthTenantObjectId(
    auth,
    req.headers.get("x-tenant-id"),
  );
  const isAdmin = auth.roles.includes("admin") && Boolean(auth.user.isActive);

  const query = isAdmin
    ? { isActive: true }
    : effectiveTenantId
      ? { _id: effectiveTenantId, isActive: true }
      : { _id: null };

  const tenants = await Tenant.find(query)
    .select("_id uuid name dominio isActive onboardingCompleted createdAt")
    .sort({ createdAt: 1 })
    .lean();

  const data = await Promise.all(
    tenants.map(async (t) => {
      const [teamsCount, projectsCount, repositoriesCount] = await Promise.all([
        Team.countDocuments({ tenantId: t._id }),
        Project.countDocuments({ tenantId: t._id }),
        Repository.countDocuments({ tenantId: t._id }),
      ]);
      return {
        _id: String(t._id),
        uuid: t.uuid,
        name: t.name,
        dominio: t.dominio,
        isActive: t.isActive,
        onboardingCompleted: Boolean(t.onboardingCompleted),
        hierarchy: {
          teamsCount,
          projectsCount,
          repositoriesCount,
        },
      };
    }),
  );

  return NextResponse.json({
    activeTenantId: effectiveTenantId ? String(effectiveTenantId) : null,
    data,
  });
}
