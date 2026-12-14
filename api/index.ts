/**
 * Vercel serverless entry point.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp } from "../server";

/** Built once per instance and reused, so a warm function skips setup. */
let appPromise: ReturnType<typeof createApp> | null = null;

const getApp = () => {
  appPromise ??= createApp();
  return appPromise;
};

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

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const app = await getApp();
    (app as unknown as (req: IncomingMessage, res: ServerResponse) => void)(req, res);
  } catch (err) {
    reportFailure(res, err);
  }
}
