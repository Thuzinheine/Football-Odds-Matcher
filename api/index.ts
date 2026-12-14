/**
 * Vercel serverless entry point.
 *
 * The platform supplies its own socket, so this file only builds the
 * Express app and hands each request to it — `server.ts` skips `listen()`
 * when it sees `VERCEL` set, which is what keeps the two entry points
 * from stepping on each other.
 *
 * The Vite dev middleware is deliberately not loaded here: in production
 * Vercel serves the built `dist/` itself (see `vercel.json`), and only
 * `/api/*` reaches this function.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp } from "../server.ts";

/** Built once per instance and reused, so a warm function skips setup. */
let appPromise: ReturnType<typeof createApp> | null = null;

const getApp = () => {
  appPromise ??= createApp();
  return appPromise;
};

/**
 * Vercel's default failure is an opaque `A server error has occurred`.
 * That page tells us nothing about which import or which line broke, so
 * any throw during setup is reported as JSON with the real message. The
 * stack is kept — this comes from our own code, not from a user request.
 */
function reportFailure(res: ServerResponse, err: unknown) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const e = err as NodeJS.ErrnoException;
  console.error("[api] function failed:", err);
  res.statusCode = 500;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(
    JSON.stringify({
      error: "Function failed to start",
      code: e?.code ?? "UNKNOWN",
      message: e?.message ?? String(err),
      stack: typeof e?.stack === "string" ? e.stack.split("\n").slice(0, 12).join("\n") : undefined,
    })
  );
}

/**
 * Vercel accepts a Node handler, but not the `(req, res) => void` shape
 * Express uses: it needs the returned promise so it can keep the
 * invocation alive until the response is flushed.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const app = await getApp();
    // Express 4 has no `handle()` (that landed in 5), so re-enter the app
    // as if this were a fresh request.
    (app as unknown as (req: IncomingMessage, res: ServerResponse) => void)(req, res);
  } catch (err) {
    reportFailure(res, err);
  }
}
