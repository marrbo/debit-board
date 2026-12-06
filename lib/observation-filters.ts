// lib/observation-filters.ts
import type mongoose from "mongoose";
import { VulnerabilityPattern } from "@/models/VulnerabilityPattern";
import { parseDBQL } from "./parseDBQL";
import { resolveDbqlString } from "./dbql";
import { resolveHierarchyScope } from "./tenant";
import { sanitizePreset, sanitizeIso, presetToMillis } from "./range-options";

// Reexport para os componentes que importavam daqui antes.
export {
  RANGE_PRESETS,
  DEFAULT_PRESET,
  type RangePreset,
} from "./range-options";

export interface ObservationFiltersInput {
  tenantId: mongoose.Types.ObjectId;
  dbqlId?: string | null;
  teamId?: string | null;
  projectId?: string | null;
  repositoryId?: string | null;
  /** Preset (`7d`, `30d`, `all`, …). Ignorado quando `rangeFrom` + `rangeTo` válidos. */
  range?: string | null;
  /** ISO. Deve vir acompanhado de `rangeTo`. */
  rangeFrom?: string | null;
  /** ISO. Deve vir acompanhado de `rangeFrom`. */
  rangeTo?: string | null;
}

/**
 * Monta a cláusula `firstSeen` a partir de preset ou range custom.
 *
 * Precedência:
 *  1. `from` + `to` válidos e coerentes (`from < to`) → `$gte` + `$lte`.
 *  2. Preset ≠ `all` → `$gte` calculado a partir de agora.
 *  3. Caso contrário → `null` (sem recorte temporal).
 */
function buildRangeClause(
  range: string | null | undefined,
  from: string | null | undefined,
  to: string | null | undefined,
): Record<string, unknown> | null {
  const isoFrom = sanitizeIso(from);
  const isoTo = sanitizeIso(to);

  if (isoFrom && isoTo) {
    const gte = new Date(isoFrom);
    const lte = new Date(isoTo);
    if (gte < lte) return { firstSeen: { $gte: gte, $lte: lte } };
  }

  const millis = presetToMillis(sanitizePreset(range));
  if (millis === 0) return null;

  return { firstSeen: { $gte: new Date(Date.now() - millis) } };
}

export async function buildObservationFilters(
  input: ObservationFiltersInput,
): Promise<ObservationFiltersResult> {
  const {
    tenantId,
    dbqlId,
    teamId,
    projectId,
    repositoryId,
    range,
    rangeFrom,
    rangeTo,
  } = input;

  const rawDbql = (await resolveDbqlString(dbqlId ?? null)) ?? "";
  const patternRes = await resolvePatternNameQuery(rawDbql);
  const scope = await resolveHierarchyScope({
    tenantId,
    teamId,
    projectId,
    repositoryId,
  });

  const clauses: Record<string, unknown>[] = [{ tenantId }];

  if (patternRes.patternIdsFilter !== null) {
    clauses.push({ patternId: { $in: patternRes.patternIdsFilter } });
  }

  if (patternRes.cleanedQuery) {
    const parsed = parseDBQL(patternRes.cleanedQuery);
    if (parsed && Object.keys(parsed).length > 0) clauses.push(parsed);
  }

  if (scope.projectNames !== null) {
    clauses.push({ project: { $in: scope.projectNames } });
  }

  if (scope.repositoryNames !== null) {
    clauses.push({ repository: { $in: scope.repositoryNames } });
  }

  const rangeClause = buildRangeClause(range, rangeFrom, rangeTo);
  if (rangeClause) clauses.push(rangeClause);

  const match: Record<string, unknown> =
    clauses.length === 1 ? clauses[0] : { $and: clauses };

  return {
    match,
    allowedProjectNames: scope.projectNames,
    allowedRepositoryNames: scope.repositoryNames,
    cleanedDbql: patternRes.cleanedQuery,
    patternIdsFilter: patternRes.patternIdsFilter,
  };
}

// ============================================================
// Resolução de `pattern.name:...` na DBQL
// ============================================================

interface PatternResolution {
  /** DBQL sem as cláusulas `pattern.name:X`. */
  cleanedQuery: string;
  /**
   * `null` = não havia `pattern.name` na DBQL (não filtrar por pattern).
   * Array (mesmo vazio) = aplicar `patternId: { $in: [...] }`.
   * Array vazio = DBQL pedia um pattern inexistente → não deve casar nada.
   */
  patternIdsFilter: mongoose.Types.ObjectId[] | null;
}

/**
 * Extrai `pattern.name:"X"` da DBQL e traduz para `VulnerabilityPattern._id`.
 *
 * ⚠️ Limitação conhecida: assume que cada cláusula `pattern.name:X` está no
 * topo da expressão (unida por `AND` implícito). Cláusulas dentro de
 * parênteses com `OR` não são combinadas corretamente — o chamador precisa
 * documentar isso ao usuário. A UI de ajuda já não expõe `pattern.name`.
 */
async function resolvePatternNameQuery(
  query: string,
): Promise<PatternResolution> {
  if (!query || !query.includes("pattern.name")) {
    return { cleanedQuery: query, patternIdsFilter: null };
  }

  const patternRegex = /pattern\.name:(?:"([^"]*)"|(\S+))/gi;
  const patternNames: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = patternRegex.exec(query)) !== null) {
    const value = match[1] ?? match[2];
    if (value) patternNames.push(value);
  }

  if (patternNames.length === 0) {
    return { cleanedQuery: query, patternIdsFilter: null };
  }

  const patterns = await VulnerabilityPattern.find({
    name: { $in: patternNames },
  })
    .select("_id")
    .lean();

  let cleaned = query.replace(patternRegex, "").replace(/\s+/g, " ").trim();
  cleaned = cleaned.replace(/^(AND|OR)\s+/i, "").replace(/\s+(AND|OR)$/i, "");

  return {
    cleanedQuery: cleaned,
    patternIdsFilter: patterns.map((p) => p._id),
  };
}

// ============================================================
// API pública
// ============================================================

export interface ObservationFiltersResult {
  /**
   * Match Mongo pronto para `Observation`. Já combina tenant + DBQL +
   * pattern.name + time + projeto + repositório + range via `$and`,
   * preservando cada filtro mesmo se houver colisão de chaves.
   */
  match: Record<string, unknown>;
  /** Nomes de projetos permitidos pelo escopo (`null` = sem restrição). */
  allowedProjectNames: string[] | null;
  /** Nomes de repositórios permitidos pelo escopo (`null` = sem restrição). */
  allowedRepositoryNames: string[] | null;
  /** DBQL original resolvido (sem cláusulas `pattern.name`). */
  cleanedDbql: string;
  /** Resultado da tradução de `pattern.name` (`null` = não havia). */
  patternIdsFilter: mongoose.Types.ObjectId[] | null;
}
