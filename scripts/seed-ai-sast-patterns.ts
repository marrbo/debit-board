// scripts/seed-ai-sast-patterns.ts
//
// Script idempotente para registrar os 5 domínios de SAST com IA na collection
// `vulnerabilitypatterns` preservando 100% do histórico legado (`origin: "debit-board"`,
// `origin: "zap"`, `ZAP-*`, `dbId`, `score`, `slaHours`, `externalIdCWE`, `recommendation`).
//
// Uso:
//   npx tsx --env-file=.env.development.local scripts/seed-ai-sast-patterns.ts --dry-run
//   npx tsx --env-file=.env.development.local scripts/seed-ai-sast-patterns.ts
//
// IMPORTANTE: Não execute automaticamente em bancos ativos sem revisão manual.

import { connectToDatabase } from "../lib/mongodb";
import { VulnerabilityPattern } from "../models/VulnerabilityPattern";
import { AI_SAST_DOMAIN_LIST } from "../lib/sast/ai-domains";
import type { AiSastDomain } from "../types/IVulnerabilityPattern";

export interface AiSastSeedRule {
  dbId: string;
  dbName: string;
  name: string;
  category: string;
  severity: "low" | "medium" | "high" | "critical";
  score: number;
  slaHours: number;
  engine: "ai_sast";
  origin: "ai-sast";
  promptDomain: AiSastDomain;
  legacyDbId: string;
  preFilterRegex: string;
  owaspCategory: string;
  externalId: string;
  externalIdCWE: string;
  reference: string;
  description: string;
  recommendation: string;
  enabled: boolean;
  deprecated: boolean;
}

const DOMAIN_DB_ID_MAP: Record<AiSastDomain, { dbId: string; dbName: string }> = {
  injection_access: {
    dbId: "AI-INJ-001",
    dbName: "ai-sast-injection-access",
  },
  auth_access_control: {
    dbId: "AI-ACC-001",
    dbName: "ai-sast-auth-access-control",
  },
  crypto_secrets_fips: {
    dbId: "AI-CRY-001",
    dbName: "ai-sast-crypto-secrets-fips",
  },
  ssrf_deserialization_xss: {
    dbId: "AI-SSRF-001",
    dbName: "ai-sast-ssrf-deserialization-xss",
  },
  supply_chain_iac_cves: {
    dbId: "AI-CFG-001",
    dbName: "ai-sast-supply-chain-iac-cves",
  },
};

export function buildAiSastSeedRules(): AiSastSeedRule[] {
  return AI_SAST_DOMAIN_LIST.map((spec) => {
    const ids = DOMAIN_DB_ID_MAP[spec.domain];
    return {
      dbId: ids.dbId,
      dbName: ids.dbName,
      name: `AI SAST — ${spec.label}`,
      category: spec.category,
      severity: spec.defaultSeverity,
      score: spec.defaultScore,
      slaHours: spec.defaultSlaHours,
      engine: "ai_sast",
      origin: "ai-sast",
      promptDomain: spec.domain,
      legacyDbId: spec.legacyDbIds[0] ?? "",
      preFilterRegex: spec.preFilterSource,
      owaspCategory: spec.owaspTop10[0] ?? "OWASP Top 10",
      externalId: `OWASP ${spec.owaspTop10[0] ?? "Top 10"}`,
      externalIdCWE: spec.cweFocus[0] ?? "CWE-0",
      reference: `${spec.owaspTop10.join(" | ")} | ${spec.complianceTags.join(" | ")}`,
      description: `Regra SAST com IA local (${spec.label}) com pré-filtro regex/Azure Code Search e validação literal anti-falso positivo. Preserva histórico das regras legadas (${spec.legacyDbIds.join(", ")}).`,
      recommendation:
        "Aplicar remediação estruturada retornada pelo motor AI SAST (com evidência literal de arquivo, linha e snippet) e validar conformidade FIPS 140-3 / ISO 27001 / CNCF.",
      enabled: true,
      deprecated: false,
    };
  });
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  await connectToDatabase();

  const rules = buildAiSastSeedRules();
  console.log(`[seed-ai-sast] modo: ${dryRun ? "DRY-RUN" : "LIVE"}`);
  console.log(`[seed-ai-sast] ${rules.length} regras AI SAST a sincronizar`);

  let created = 0;
  let skipped = 0;

  for (const rule of rules) {
    const existing = await VulnerabilityPattern.findOne({ dbId: rule.dbId }).lean();
    if (existing) {
      skipped++;
      console.log(`  = [SKIP] ${rule.dbId} já existe`);
      continue;
    }

    if (dryRun) {
      created++;
      console.log(`  + [DRY] criaria ${rule.dbId} (${rule.promptDomain})`);
      continue;
    }

    await VulnerabilityPattern.create(rule);
    created++;
    console.log(`  + [OK] criado ${rule.dbId} (${rule.promptDomain})`);
  }

  console.log(`[seed-ai-sast] concluído: created=${created}, skipped=${skipped}`);
}

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes("seed-ai-sast-patterns");

if (isDirectRun) {
  main().catch((err) => {
    console.error("[seed-ai-sast] erro:", err);
    process.exit(1);
  });
}
