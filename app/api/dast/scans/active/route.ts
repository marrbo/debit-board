// app/api/dast/scans/active/route.ts
import { NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { Scan } from "@/models/Scan";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = toObjectId(auth.user.tenantId);
  if (!tenantId) {
    return NextResponse.json({ hasActive: false }, { status: 400 });
  }

  try {
    await connectToDatabase();
    const count = await Scan.countDocuments({
      tenantId,
      type: "dast",
      status: { $in: ["pending", "running"] },
    });

    return NextResponse.json({ hasActive: count > 0 });
  } catch {
    return NextResponse.json({ hasActive: false }, { status: 500 });
  }
}
