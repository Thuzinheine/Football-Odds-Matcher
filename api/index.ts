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
 * `/api/*` reaches this function. That keeps the bundle small enough to
 * boot inside a cold start.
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
 * Vercel accepts a Node handler, but not the `(req, res) => void` shape
 * Express uses: it needs the returned promise so it can keep the
 * invocation alive until the response is flushed.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await getApp();
  // Express 4 has no `handle()` (that landed in 5), so re-enter the app
  // as if this were a fresh request.
  (app as unknown as (req: IncomingMessage, res: ServerResponse) => void)(req, res);
}
