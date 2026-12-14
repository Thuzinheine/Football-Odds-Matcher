/**
 * Development entry point — `npm run dev` only.
 *
 * This is the one file that loads Vite, and it is never reachable from
 * `api/index.ts`. That separation is the whole point: a bundler that
 * follows `import("vite")` pulls Vite's native Rust binaries into its
 * output, and on a build host without a matching binary the function
 * fails before a single route exists. Every Vercel deployment after the
 * first was blocked on exactly that ("Cannot find native binding",
 * "Could not resolve @vitejs/devtools/config").
 *
 * Keep `vite` out of server.ts and out of the serverless handler; this
 * file is the only place it may appear.
 */
import { createApp } from "./server.ts";

const port = Number(process.env.PORT || 3000);

const app = await createApp({ devMiddleware: true });
const { createServer: createViteServer } = await import("vite");
const vite = await createViteServer({ server: { middlewareMode: true } });
// Mounted after the API routes, so a scan request is answered by the
// route and not by Vite's SPA fallback.
app.use(vite.middlewares);
app.listen(port, "0.0.0.0", () => {
  console.log(`Server running at http://localhost:${port}`);
});
