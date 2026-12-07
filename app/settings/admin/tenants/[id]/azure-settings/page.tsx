// app/settings/admin/tenants/[id]/azure-settings/page.tsx
import { redirect } from "next/navigation";

/**
 * Rota legada de configuração Azure DevOps por tenant.
 * Redireciona para o conector Azure em /settings/connectors no contexto do tenant ativo.
 */
export default async function TenantAzureSettingsRedirect() {
  redirect("/settings/connectors?connector=azure-search-code");
}
