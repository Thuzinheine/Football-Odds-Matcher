/**
 * Local production entry point — what the esbuild bundle runs.
 *
 * Free of Vite by construction: it imports `server.ts`, which imports
 * neither Vite nor this file.
 */
import { startServer } from "./server.ts";

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exitCode = 1;
});
