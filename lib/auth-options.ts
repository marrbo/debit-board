// lib/auth-options.ts
import type { NextAuthOptions } from "next-auth";
import KeycloakProvider from "next-auth/providers/keycloak";
import { connectToDatabase } from "./mongodb";
import { Tenant } from "@/models/Tenant";
import mongoose from "mongoose";
import { cookies } from "next/headers";
import { User } from "@/models/User";
import { ensureGlobalTeam, resolveTenantFallback } from "./tenant";

const KEYCLOAK_LOCAL_URL = "http://localhost:8080";
const REALM = "debit-board";
const ADMIN_GROUP = "Administrators";

/**
 * Detecta se os cookies de sessão devem ser marcados com `Secure`.
 *
 * Ordem de precedência:
 *  1. `NEXTAUTH_USE_SECURE_COOKIES` — override explícito ("true" | "false")
 *  2. `NEXTAUTH_URL` — se começar com "https://", usa secure
 *  3. Fallback: `NODE_ENV === "production"`
 *
 * O ponto (1) existe porque em ambientes atrás de proxy reverso
 * (Cloudflare, ALB, Nginx) a URL pública pode não refletir o esquema
 * real, e você pode querer forçar o comportamento sem mexer no resto.
 */
function detectSecureCookies(): boolean {
  const explicit = process.env.NEXTAUTH_USE_SECURE_COOKIES;
  if (explicit === "true") return true;
  if (explicit === "false") return false;

  const url = process.env.NEXTAUTH_URL;
  if (url) return url.startsWith("https://");

  return process.env.NODE_ENV === "production";
}

function decodeJwtPayloadUnsafe(jwt?: string): Record<string, unknown> | null {
  if (!jwt) return null;
  const parts = jwt.split(".");
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractKeycloakOrgCandidates(
  kcProfile: Record<string, unknown>,
  account?: { id_token?: string; access_token?: string } | null,
): { primaryOrg: string | null; candidates: string[] } {
  const rawSources: unknown[] = [
    kcProfile.organization,
    kcProfile.organizations,
  ];

  const idClaims = decodeJwtPayloadUnsafe(account?.id_token);
  const accessClaims = decodeJwtPayloadUnsafe(account?.access_token);
  if (idClaims) {
    rawSources.push(idClaims.organization, idClaims.organizations);
  }
  if (accessClaims) {
    rawSources.push(accessClaims.organization, accessClaims.organizations);
  }

  const candidates: string[] = [];
  for (const src of rawSources) {
    if (!src) continue;
    if (typeof src === "string") {
      candidates.push(src);
    } else if (Array.isArray(src)) {
      for (const item of src) {
        if (typeof item === "string") {
          candidates.push(item);
        } else if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          for (const key of ["id", "name", "alias", "slug"]) {
            if (typeof rec[key] === "string")
              candidates.push(rec[key] as string);
          }
        }
      }
    } else if (typeof src === "object") {
      for (const [k, val] of Object.entries(src as Record<string, unknown>)) {
        if (k) candidates.push(k);
        if (val && typeof val === "object") {
          const rec = val as Record<string, unknown>;
          for (const key of ["id", "name", "alias", "slug"]) {
            if (typeof rec[key] === "string")
              candidates.push(rec[key] as string);
          }
        }
      }
    }
  }

  const unique = Array.from(
    new Set(candidates.map((c) => c.trim()).filter(Boolean)),
  );
  return {
    primaryOrg: unique[0] ?? null,
    candidates: unique,
  };
}

const useSecureCookies = detectSecureCookies();

export const authOptions: NextAuthOptions = {
  debug: false,
  useSecureCookies: useSecureCookies,
  secret: process.env.NEXTAUTH_SECRET,
  providers: [
    KeycloakProvider({
      clientId: process.env.KEYCLOAK_CLIENT_ID!,
      clientSecret: process.env.KEYCLOAK_CLIENT_SECRET!,
      issuer: process.env.KEYCLOAK_ISSUER!,
      authorization: {
        url: `${process.env.KEYCLOAK_ISSUER}/protocol/openid-connect/auth`,
        params: {
          scope: "openid profile email groups organization",
          // Força o locale PT-BR na tela do Keycloak, alinhado ao app.
          ui_locales: "pt-BR",
        },
      },
      token: `${KEYCLOAK_LOCAL_URL}/realms/${REALM}/protocol/openid-connect/token`,
      userinfo: `${KEYCLOAK_LOCAL_URL}/realms/${REALM}/protocol/openid-connect/userinfo`,
      jwks_endpoint: `${KEYCLOAK_LOCAL_URL}/realms/${REALM}/protocol/openid-connect/certs`,
      client: {
        token_endpoint_auth_method: "client_secret_post",
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, profile, account }) {
      if (account?.provider === "keycloak" && profile) {
        const kcProfile = profile as Record<string, any>;

        token.sub = kcProfile.sub ?? token.sub;
        token.email = kcProfile.email ?? token.email;
        token.name =
          kcProfile.name ?? kcProfile.preferred_username ?? token.name;

        const groups = Array.isArray(kcProfile.groups) ? kcProfile.groups : [];
        token.groups = groups;

        let orgCandidates: string[] = [];
        const extracted = extractKeycloakOrgCandidates(kcProfile, account);
        orgCandidates = extracted.candidates;
        if (extracted.primaryOrg) {
          token.organization = extracted.primaryOrg;
          if (mongoose.Types.ObjectId.isValid(extracted.primaryOrg)) {
            token.organizationData = { tenantId: extracted.primaryOrg };
            token.tenantId = extracted.primaryOrg;
          } else {
            // Limpa tenantId anterior quando a org vem por slug/nome
            // para evitar reutilizar tenant antigo antes do resolveTenantFallback.
            delete token.tenantId;
          }
        }

        const roles = (kcProfile.realm_access?.roles ?? []) as string[];
        token.realmRoles = roles;

        const isInAdminGroup = groups.some(
          (g: string) => g === ADMIN_GROUP || g === `/${ADMIN_GROUP}`,
        );
        token.isAdmin =
          isInAdminGroup ||
          roles.includes("admin") ||
          token.email === process.env.NEXT_PUBLIC_ADMIN_EMAIL;

        // Propaga o JWT ID (jti) do Keycloak — disponível no profile
        token.jti = kcProfile.jti ?? token.jti;

        await connectToDatabase();
        const tenant = await resolveTenantFallback({
          tenantId: token.tenantId ? String(token.tenantId) : null,
          organization:
            typeof token.organization === "string" ? token.organization : null,
          organizationCandidates: orgCandidates,
          sub: typeof token.sub === "string" ? token.sub : null,
          email: typeof token.email === "string" ? token.email : null,
        });
        if (tenant) {
          token.tenantId = String(tenant._id);
          token.organization = tenant.name || token.organization;
          token.azureSettings = tenant.azureSettings;
          token.organizationData = {
            tenantId: String(tenant._id),
            domain: tenant.dominio,
            id: tenant.uuid,
            isActive: tenant.isActive,
          };
          token.isActive = tenant.isActive;
          token.onboardingCompleted = tenant.onboardingCompleted;

          if (token.sub) {
            await User.updateOne(
              { sub: String(token.sub) },
              { $set: { tenantId: tenant._id } },
            ).catch(() => {});
          }
          await ensureGlobalTeam(tenant._id).catch(() => {});
        }
      }

      if (
        (user || account?.provider === "keycloak") &&
        (!token.tenantId || !token.azureSettings)
      ) {
        await connectToDatabase();
        const tenant = await resolveTenantFallback({
          tenantId: token.tenantId ? String(token.tenantId) : null,
          organization:
            typeof token.organization === "string" ? token.organization : null,
          sub: typeof token.sub === "string" ? token.sub : null,
          email: typeof token.email === "string" ? token.email : null,
        });
        if (tenant) {
          token.tenantId = String(tenant._id);
          token.azureSettings = tenant.azureSettings;
          token.organizationData = {
            tenantId: String(tenant._id),
            domain: tenant.dominio,
            id: tenant.uuid,
            isActive: tenant.isActive,
          };
          token.isActive = tenant.isActive;
          token.onboardingCompleted = tenant.onboardingCompleted;
          await ensureGlobalTeam(tenant._id).catch(() => {});
        }
      }

      return token;
    },

    async session({ session, token }) {
      const cookieStore = await cookies();
      const impersonatingUser = cookieStore.get("impersonating_user")?.value;
      const impersonatingAdmin = cookieStore.get(
        "impersonating_admin_id",
      )?.value;

      if (impersonatingUser && impersonatingAdmin) {
        await connectToDatabase();
        const target = await User.findOne({ sub: impersonatingUser }).lean();

        if (target) {
          const tenant = target.tenantId
            ? await Tenant.findById(target.tenantId).lean()
            : null;
          if (tenant?._id) {
            await ensureGlobalTeam(tenant._id).catch(() => {});
          }

          session.user = {
            ...session.user,
            // 🔥 String(), não ObjectId: o Next 16 recusa BSON no
            //    boundary Server → Client.
            _id: String(target._id),
            sub: target.sub,
            name: target.name,
            email: target.email,
            avatar: target.avatar,
            role: (target as any).role ?? "user",
            tenantId: tenant?._id ? String(tenant._id) : undefined,
            onboardingCompleted: target.onboardingCompleted,
            isActive: target.isActive ?? true,
            impersonating: true,
            originalAdminSub: impersonatingAdmin,
            // Nunca dá privilégio de admin em impersonação
            isAdmin: false,
            // RBAC — impersonação herda os grupos do alvo, mas o
            // `isAdmin: false` acima bloqueia qualquer escalação.
            groups: (target as any).groups ?? [],
            realmRoles: [],
          };

          return session;
        }
      }

      // ---- Caminho normal (sem impersonação) ----
      if (session.user) {
        session.user.sub = (token.sub as string) ?? "";
        session.user.email = (token.email as string) ?? session.user.email;
        session.user.name = (token.name as string) ?? session.user.name;

        session.user.isAdmin = token.isAdmin ?? false;
        session.user.isActive = token.isActive ?? true;
        // 🔥 `token.tenantId` pode ser ObjectId no primeiro request
        //    (recém-criado em `jwt()`); String() normaliza.
        session.user.tenantId = token.tenantId
          ? String(token.tenantId)
          : undefined;
        session.user.organization = token.organization;
        session.user.onboardingCompleted = token.onboardingCompleted;
        session.user.azureSettings = token.azureSettings;

        // 🔥 RBAC — claims expostas para o client derivar papéis
        //    via `rolesFromSession()`. Não mutar `session.user` para
        //    `roles: Role[]` aqui: mantemos as claims cruas e
        //    deixamos a derivação no `lib/permissions.ts` (puro,
        //    testável, idêntico em client e server).
        session.user.groups = (token.groups as string[]) ?? [];
        session.user.realmRoles = (token.realmRoles as string[]) ?? [];

        session.user.impersonating = false;
      }

      return session;
    },
  },
  pages: { signIn: "/login" },
  session: { strategy: "jwt" },
};
