// Vercel serverless entry point.
//
// Kept in plain JavaScript with ESM syntax on purpose. The platform traces
// this file to decide which other files it uploads with the function, and
// its tracer (the same @vercel/nft you can install locally) does not follow
// TypeScript: with an equivalent api/index.ts the trace returned 2 files
// and silently left server.ts out of the upload, so every request died at
// module load with FUNCTION_INVOCATION_FAILED and no stack for the
// handler's own try/catch to report. Measured from here: 3 files with
// server.ts present.
//
// The import below names the .ts source explicitly. An import of
// "../server.js" resolves to the stale root-level bundle instead — 371
// files — which is the trap this file exists to avoid.
import { createApp } from "../server.ts";

// Built once per instance and reused, so a warm function skips setup.
let appPromise = null;

const getApp = () => {
  appPromise ??= createApp();
  return appPromise;
};

// Vercel's default failure is an opaque `A server error has occurred`.
// Report any setup throw as JSON with the real message instead.
function reportFailure(res, err) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const e = err || {};
  console.error("[api] function failed:", err);
  res.statusCode = 500;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(
    JSON.stringify({
      error: "Function failed to start",
      code: e.code || "UNKNOWN",
      message: e.message || String(err),
      stack: typeof e.stack === "string" ? e.stack.split("\n").slice(0, 12).join("\n") : undefined,
    })
  );
}

// Vercel needs the returned promise so the invocation outlives the
// response flush, which is why this is async and awaited below.
async function handler(req, res) {
  try {
    const app = await getApp();
    app(req, res);
  } catch (err) {
    reportFailure(res, err);
  }
}

export default handler;
