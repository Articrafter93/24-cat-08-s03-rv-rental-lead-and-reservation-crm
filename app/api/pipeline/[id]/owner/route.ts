import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAccount } from "@/lib/auth/current-account";
import { assignPipelineOwner } from "@/lib/data";
import { PipelineRecordNotFoundError } from "@/lib/data/errors";

const AssignOwnerSchema = z.object({
  ownerId: z.string().min(1),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const account = await getCurrentAccount();
  if (!account) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  // A malformed body is a client error (400), not a server crash (500).
  const body = await request.json().catch(() => null);
  const parsed = AssignOwnerSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: z.flattenError(parsed.error) }, { status: 400 });
  }

  try {
    const entry = await assignPipelineOwner(id, parsed.data.ownerId, account.id);
    return NextResponse.json({ success: true, entry });
  } catch (error) {
    // An unknown entry or owner is a 404, not a server error.
    if (error instanceof PipelineRecordNotFoundError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}
