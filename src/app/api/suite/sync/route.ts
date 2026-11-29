import { NextResponse } from "next/server";
import { currentUser } from "@/server/auth";
import { fail, unauthorized } from "@/server/http";
import { syncSuite } from "@/server/suite";

export const dynamic = "force-dynamic";

/**
 * « Synchroniser » (Suite page): sends every project to SUITE_WEBHOOK_URL ("projects.sync") and says
 * what the other tool answered. Admins only, or the API token (which speaks for the first admin).
 */
export async function POST() {
  const me = await currentUser();
  if (!me) return unauthorized();
  if (me.role !== "admin") return fail("Réservé aux administrateurs", 403);
  const result = await syncSuite(me.id);
  return result.ok ? NextResponse.json(result) : fail(result.error, 502);
}
