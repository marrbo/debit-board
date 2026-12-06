// app/api/sast/patterns/route.ts
import { NextResponse, type NextRequest } from "next/server";
import { VulnerabilityPattern } from "@/models/VulnerabilityPattern";
import { connectToDatabase } from "@/lib/mongodb";
import { requireSession } from "@/lib/api-auth";

/**
 * Lista os patterns SAST ativos disponíveis para seleção no modal de perfil.
 * Aceita `?origin=debit-board|ai-sast|all` (default: `debit-board`).
 */
export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  await connectToDatabase();

  const originParam = req.nextUrl.searchParams.get("origin") || "debit-board";

  let filter: Record<string, unknown>;
  if (originParam === "ai-sast") {
    filter = {
      enabled: true,
      deprecated: { $ne: true },
      $or: [{ origin: "ai-sast" }, { engine: "ai_sast" }],
    };
  } else if (originParam === "all") {
    filter = {
      enabled: true,
      deprecated: { $ne: true },
      category: { $ne: "DAST" },
      origin: { $ne: "zap" },
      dbId: { $not: /^ZAP-/i },
      $or: [
        { origin: "debit-board", queryPattern: { $exists: true, $nin: ["", null] } },
        { origin: "ai-sast" },
        { engine: "ai_sast" },
      ],
    };
  } else {
    filter = {
      enabled: true,
      deprecated: { $ne: true },
      origin: "debit-board",
      category: { $ne: "DAST" },
      dbId: { $not: /^ZAP-/i },
      queryPattern: { $exists: true, $nin: ["", null] },
    };
  }

  const patterns = await VulnerabilityPattern.find(filter)
    .select({
      _id: 1,
      dbId: 1,
      dbName: 1,
      name: 1,
      category: 1,
      severity: 1,
      origin: 1,
    })
    .sort({ category: 1, name: 1 })
    .lean();

  return NextResponse.json({ patterns });
}
