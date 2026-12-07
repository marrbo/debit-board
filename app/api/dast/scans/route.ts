// app/api/dast/scans/route.ts
import { type NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { Scan } from "@/models/Scan";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";
import { attachScanTargets } from "@/lib/scan-context";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = toObjectId(auth.user.tenantId);
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  try {
    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const limit = Math.max(1, parseInt(searchParams.get("limit") || "10", 10));
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const skip = (page - 1) * limit;
    const sortField = searchParams.get("sort") || "scanDate";
    const sortOrder = searchParams.get("order") === "asc" ? 1 : -1;

    const filter = { tenantId, type: "dast" as const };

    const [jobs, total] = await Promise.all([
      Scan.find(filter)
        .sort({ [sortField]: sortOrder })
        .skip(skip)
        .limit(limit)
        .lean(),
      Scan.countDocuments(filter),
    ]);

    await attachScanTargets(tenantId, jobs);

    return NextResponse.json({
      data: jobs.map((j) => ({
        ...j,
        _id: j._id.toString(),
        createdAt: j.createdAt ?? j.scanDate,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
