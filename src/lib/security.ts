import { NextResponse } from "next/server";

/**
 * Same-origin verification for mutating route handlers (security charter
 * §4.1.2). Loopback binding does not stop blind cross-origin POSTs from a
 * malicious page in the operator's browser; browsers always attach `Origin`
 * to cross-origin requests, so a present-but-mismatched Origin is rejected.
 * Requests without an Origin header (curl, server-side) are allowed — v1 is
 * a local single-user tool.
 */
export function requireSameOrigin(req: Request): NextResponse | null {
  const origin = req.headers.get("origin");
  if (!origin || origin === "null") {
    return origin === "null"
      ? NextResponse.json({ error: "Cross-origin request rejected" }, { status: 403 })
      : null;
  }
  const host = req.headers.get("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return NextResponse.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }
  if (!host || originHost !== host) {
    return NextResponse.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }
  return null;
}
