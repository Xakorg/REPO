import { NextRequest, NextResponse } from "next/server";

import { mailBucket } from "@/lib/mail/storage";
import { requireMailSessionOrBearer, toRouteError } from "@/lib/mail/server";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * ATTACHMENT DOWNLOAD
 * ============================================================================
 * `GET /api/mail/attachments/<objectPath>` — 302 to a short-lived signed URL.
 *
 * The path after `/api/mail/attachments/` is the full Firebase Storage object
 * path, for example
 * `users/{uid}/mail/attachments/{attachmentId}/invoice.pdf`.
 *
 * The bytes are never proxied through this function. Storage already serves
 * them, and a signed URL keeps the transfer off the server's bandwidth budget
 * and out of its memory. What this route adds is the authorisation step:
 *
 *   1. the caller must hold a mail session (cookie) or a Firebase ID token;
 *   2. the object path must begin with the caller's own `users/{uid}/` prefix.
 *
 * Step 2 is the whole security story. Without it, any authenticated user could
 * hand this route another account's object path and walk away with a signed
 * URL. The check is a prefix test on the string the caller supplied, so it runs
 * before any network call and cannot be bypassed by an object that does not
 * exist yet: a miss and a denial are both a 404, so the route does not confirm
 * whether another user's object exists.
 */

type RouteContext = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const session = await requireMailSessionOrBearer(req);
    const { path } = await context.params;

    const segments = path ?? [];
    if (segments.length === 0) {
      return NextResponse.json({ error: "Missing attachment path." }, { status: 400 });
    }

    // Next.js has already split the URL on `/`; each segment is still
    // percent-encoded, so decode before it reaches the SDK.
    const objectPath = segments.map((segment) => decodeURIComponent(segment)).join("/");

    if (!objectPath.startsWith(`users/${session.uid}/`)) {
      return NextResponse.json({ error: "Not found." }, { status: 404 });
    }

    const bucket = mailBucket();
    const file = bucket.file(objectPath);

    const [exists] = await file.exists();
    if (!exists) {
      return NextResponse.json({ error: "Not found." }, { status: 404 });
    }

    const [url] = await file.getSignedUrl({
      action: "read",
      expires: Date.now() + 5 * 60 * 1000,
    });

    return NextResponse.redirect(url);
  } catch (error) {
    const routeError = toRouteError(error, "GET /api/mail/attachments/[...path]");
    return NextResponse.json(routeError.body, { status: routeError.status });
  }
}
