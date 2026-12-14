/**
 * Local entry point — what `npm run dev` and the esbuild bundle run.
 *
 * Kept separate from `server.ts` because that module must stay
 * side-effect-free: the Vercel function imports it, and a listener at
 * module scope would try to bind a port inside the sandbox and crash.
 */
import { startServer } from "./server.ts";

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exitCode = 1;
});
