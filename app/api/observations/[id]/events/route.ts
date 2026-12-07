// app/api/observations/[id]/events/route.ts
import { NextResponse, type NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { ObservationEvent } from "@/models/ObservationEvent";
import { Observation } from "@/models/Observation";
import { Scan } from "@/models/Scan";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/**
 * Lista eventos (timeline/lifecycle) de uma observation, paginados por
 * cursor `before`. Retorna os eventos mais recentes primeiro.
 *
 * @summary Timeline de uma observation
 * @tags Observations, Events
 * @route GET /api/observations/{id}/events
 */
export async function GET(
  req: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  const { id } = await props.params;

  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = toObjectId(auth.user.tenantId);
  const observationId = toObjectId(id);
  if (!observationId) {
    return NextResponse.json({ error: "ID inválido." }, { status: 400 });
  }

  await connectToDatabase();

  const { searchParams } = new URL(req.url);
  const rawLimit = Number(searchParams.get("limit"));
  const limit = Math.min(Math.max(rawLimit || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const before = searchParams.get("before");

  const filter: Record<string, unknown> = {
    tenantId,
    observationIds: observationId,
  };
  if (before) {
    const beforeDate = new Date(before);
    if (!isNaN(beforeDate.getTime())) filter.at = { $lt: beforeDate };
  }

  const events = await ObservationEvent.find(filter)
    .sort({ at: -1 })
    .limit(limit + 1)
    .lean();

  // Backfill automático de evento inicial para observações DAST criadas antes do tracking de Activity
  if (events.length === 0 && !before && tenantId) {
    const obs = await Observation.findOne({ _id: observationId, tenantId })
      .select("_id scanId patternId query filePath firstSeen branch category")
      .lean();
    if (obs && (obs.branch === "live" || obs.category === "DAST")) {
      const scan = obs.scanId
        ? await Scan.findById(obs.scanId).select("_id scanId").lean()
        : null;
      const detectedEvent = await ObservationEvent.create({
        tenantId,
        type: "detected",
        at: obs.firstSeen ?? new Date(),
        actor: scan
          ? {
              type: "scan",
              scanId: scan._id,
              displayName: scan.scanId || String(scan._id),
            }
          : { type: "system", displayName: "OWASP ZAP" },
        observationIds: [obs._id],
        patternId: obs.patternId,
        patternName: obs.query,
        metadata: {
          observationCount: 1,
          files: obs.filePath ? [obs.filePath] : [],
        },
      });
      return NextResponse.json({
        events: [detectedEvent.toObject()],
        nextBefore: null,
      });
    }
  }

  const hasMore = events.length > limit;
  const sliced = hasMore ? events.slice(0, limit) : events;
  const nextBefore = hasMore
    ? sliced[sliced.length - 1].at.toISOString()
    : null;

  return NextResponse.json({ events: sliced, nextBefore });
}
