import { NextResponse } from "next/server";
import { unverifiedSession } from "../../../lib/backend-proxy";

/** Lets client components ask "am I logged in, as whom, and until when"
 * without ever reading the httpOnly JWT cookie themselves - this route reads
 * it server-side and returns only the non-secret account id and expiry. Both
 * are unverified claims, for display and for the dashboard's expiry clock. */
export async function GET() {
  return NextResponse.json(await unverifiedSession());
}
