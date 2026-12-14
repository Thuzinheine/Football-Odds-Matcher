// Vercel serverless entry point.
//
// Kept in plain JavaScript with ESM syntax on purpose. The platform traces
// this file to decide which other files it uploads with the function, and
// its tracer (the same @vercel/nft you can install locally) does not follow
// TypeScript: with an equivalent api/index.ts the trace returned 2 files
// and silently left the server module out of the upload, so every request
// died at module load with FUNCTION_INVOCATION_FAILED and no stack for the
// handler's own try/catch to report.
//
// The import below names server.js, which `npm run build:web` compiles from
// server.ts before this file is ever traced. Importing "../server.ts" works
// too, but only from Node 22.18 onwards and only while the source stays
// within erasable syntax; the compiled file removes both conditions. It
// must not name a .ts file, or the trace uploads source the runtime has to
// strip.
import { createApp } from "../server.js";

// Built once per instance and reused, so a warm function skips setup.
let appPromise = null;

const getApp = () => {
  appPromise ??= createApp({ apiOnly: true });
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
// response flush, which is why this is async.
//
// Express's app is a plain (req, res) => void callable, not a promise: it
// has already started its own work by the time it returns. So the upload
// below has to wait for `res` to finish, or the platform sees the handler
// settle with nothing written and answers 500 itself.
async function handler(req, res) {
  try {
    const app = await getApp();
    await new Promise((resolve, reject) => {
      const done = (err) => (err ? reject(err) : resolve());
      res.once("finish", () => done());
      res.once("close", () => done());
      try {
        app(req, res, done);
      } catch (err) {
        done(err);
      }
    });
  } catch (err) {
    reportFailure(res, err);
  }
}

export default handler;
