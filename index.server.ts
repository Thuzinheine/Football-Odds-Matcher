/**
 * Local production entry point — what `npm start` runs.
 *
 * Two consumers share this file, and both need the server up:
 *
 * - locally, `npm run build` compiles it next to server.ts, and running
 *   it serves the built app and the API on PORT;
 * - on the platform, nothing imports it at all. The function entry
 *   (api/index.js) imports the module for createApp() alone and lets the
 *   platform own the socket.
 *
 * It is compiled to server.js at build time so that the runtime never
 * has to load a .ts file. Type stripping covers the syntax in server.ts,
 * but it is only on by default from Node 22.18, and the platform's exact
 * runtime version is not something this repo should gamble on.
 */
import { startServer } from "./server.js";

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exitCode = 1;
});
