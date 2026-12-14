import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const Type = {
  STRING: "STRING",
  NUMBER: "NUMBER",
  INTEGER: "INTEGER",
  BOOLEAN: "BOOLEAN",
  ARRAY: "ARRAY",
  OBJECT: "OBJECT",
};
// Nothing in this file may import `vite`. The dev middleware lives in
// dev-server.ts for that reason — see the note above createApp().

// Nothing here may throw at import time.
//
// This module is loaded by the serverless entry, and anything that throws
// before the handler exists cannot be caught by it — the platform answers
// with an opaque FUNCTION_INVOCATION_FAILED instead. So the module URL is
// read defensively: a bundler or a host that supplies its own loader may
// expose no import.meta at all.
function moduleDirname(): string {
  try {
    const url = typeof import.meta !== "undefined" ? import.meta.url : undefined;
    if (typeof url === "string" && url.startsWith("file:")) {
      return path.dirname(fileURLToPath(url));
    }
  } catch {
    // fall through to the working directory
  }
  return process.cwd();
}

const __dirname = moduleDirname();

// Load .env first, then .env.local (overriding if present). Guarded for
// the same reason: a read-only or absent filesystem must not crash the
// import, and there is nothing in .env to find on the platform anyway.
try {
  dotenv.config({ path: path.resolve(__dirname, ".env") });
  const envLocalPath = path.resolve(__dirname, ".env.local");
  if (fs.existsSync(envLocalPath)) {
    dotenv.config({ path: envLocalPath, override: true });
  }
} catch (err) {
  console.warn("[server] skipped .env loading:", (err as Error)?.message);
}

type ApiProvider = "gemini" | "openrouter";

// Kept current so new setups never start on a retired model ID. Only sent to
// OpenRouter (or an OpenAI-compatible endpoint), never to the Gemini API.
const DEFAULT_OPENROUTER_MODEL = "google/gemini-3.8-flash";

function resolveGeminiKey(customApiKey?: string): string {
  const key = (customApiKey || process.env.GEMINI_API_KEY || "").trim();
  if (!key || key === "MY_GEMINI_API_KEY") {
    return "";
  }
  return key;
}

function resolveOpenRouterKey(customApiKey?: string): string {
  const key = (customApiKey || process.env.OPENROUTER_API_KEY || "").trim();
  return key;
}

function resolveOpenRouterModel(customModel?: string): string {
  return (customModel || process.env.OPENROUTER_MODEL || "").trim() || DEFAULT_OPENROUTER_MODEL;
}

function resolveOpenRouterEndpoint(customEndpoint?: string): string {
  const fallback = "https://openrouter.ai/api/v1/chat/completions";
  const raw = (customEndpoint || process.env.OPENROUTER_BASE_URL || "").trim();
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Invalid endpoint protocol");
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (cleanPath.endsWith("/chat/completions")) {
      return parsed.toString().replace(/\/+$/, "");
    }
    if (cleanPath === "" || cleanPath === "/") {
      parsed.pathname = "/api/v1/chat/completions";
      return parsed.toString();
    }
    parsed.pathname = `${cleanPath}/chat/completions`;
    return parsed.toString();
  } catch {
    throw new Error("Invalid OpenRouter / OpenAI-compatible Endpoint URL.");
  }
}

function parseJsonStrict(rawText: string, contextLabel: string) {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    console.error(`JSON parse failed (${contextLabel}):`, rawText);
    throw new Error(`AI response format invalid during ${contextLabel}. Please try scanning again.`);
  }
}

/**
 * Google SDK errors surface as `{"error":{"code":404,"message":"This model ... is
 * no longer available ..."}}`. Turn that opaque JSON into a readable reason.
 * Returns null when the error is not provider JSON.
 */
function extractProviderError(err: any): { code?: number; message: string; status?: string } | null {
  const candidates = [err?.message, err?.error?.message, err?.toString?.()]
    .filter((v): v is string => typeof v === "string" && v.trim().startsWith("{"));

  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw);
      const inner = parsed?.error ?? parsed;
      if (inner && typeof inner.message === "string") {
        return {
          code: typeof inner.code === "number" ? inner.code : undefined,
          message: inner.message,
          status: typeof inner.status === "string" ? inner.status : undefined,
        };
      }
    } catch {
      // Not JSON — keep looking.
    }
  }
  return null;
}

function toApiError(err: any): { status: number; message: string } {
  const providerError = extractProviderError(err);
  if (!providerError) {
    return { status: 502, message: err?.message || "AI provider request failed." };
  }

  const { code, message, status: providerStatus } = providerError;
  const isModelMissing = /no longer available|not found|not supported|does not exist/i.test(message);
  const isAuthError = /api key not valid|unauthenticated|permission|unauthorized|invalid api key/i.test(message);
  const retryAfter = message.match(/retry in ([\d.]+)s/i);

  if (isModelMissing) {
    const suggested = message.match(/use (?:models\/)?([a-z0-9.\-]+gemini[a-z0-9.\-]*)/i);
    const suggestion = suggested
      ? ` Suggested model: ${suggested[1].replace(/^models\//, "")} — set GEMINI_MODELS in .env to use it.`
      : " Set GEMINI_MODELS in .env to a currently available model.";
    return {
      status: 502,
      message: `Gemini model unavailable: ${message}${suggestion}`,
    };
  }

  if (isAuthError) {
    return { status: 401, message: `Gemini API key rejected: ${message}` };
  }

  if (code === 429 || providerStatus === "RESOURCE_EXHAUSTED") {
    return {
      status: 429,
      message: retryAfter
        ? `Gemini quota reached — retry in about ${Math.ceil(Number(retryAfter[1]))}s, or switch to OpenRouter in Settings.`
        : "Gemini quota reached — try again later, or switch to OpenRouter in Settings.",
    };
  }

  return { status: 502, message: `Gemini request failed: ${message}` };
}

// Gemini retired the 2.5 series (gemini-2.5-pro now answers 404 and asks for
// gemini-3.8-flash instead). Prefer the current models and keep the ones that
// are still served as later fallbacks. Override with GEMINI_MODELS="a,b".
const DEFAULT_GEMINI_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash-lite",
];

function resolveGeminiModels(): string[] {
  const configured = (process.env.GEMINI_MODELS || "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : DEFAULT_GEMINI_MODELS;
}

// Models retired (2.5 Flash / 2.5 Pro) or currently 404 are removed at runtime.
const retiredModels = new Set<string>();
// Latency routing: if the primary only answers after SLOW_MODEL_MS, remember the
// next model in the order as primary so later scans skip the slow one.
const slowModelMs = Math.max(3000, Number(process.env.SLOW_MODEL_MS || 15000));
let modelChain: string[] | null = null;

function getGeminiModelChain(): string[] {
  if (!modelChain) {
    modelChain = resolveGeminiModels();
  }
  modelChain = modelChain.filter((m) => !retiredModels.has(m));
  return modelChain.length > 0 ? modelChain : resolveGeminiModels();
}

function rememberSlowModel(model: string, elapsedMs: number) {
  const chain = getGeminiModelChain();
  const index = chain.indexOf(model);
  if (index < 0 || index >= chain.length - 1 || elapsedMs < slowModelMs) return;
  console.warn(`Model ${model} took ${elapsedMs}ms; trying ${chain[index + 1]} first from now on.`);
  modelChain = [...chain.slice(0, index), ...chain.slice(index + 1), model];
}

type ScanMode = "fast" | "balanced" | "accurate";

// Latency presets. "fast" leads with the lite models and asks for no thinking;
// "balanced" also leads with lite but allows light thinking for messier photos;
// "accurate" spends thinking tokens on the full flash model for hard-to-read
// sheets. Measured on a real sheet: 3.8-flash with low thinking answered in
// 29–49s, which a lite model avoids entirely.
const SCAN_MODE_PRESETS: Record<ScanMode, { models: string[]; thinkingLevel: string; fastFallback: boolean }> = {
  fast: {
    models: ["gemini-3.5-flash-lite", "gemini-3.6-flash"],
    thinkingLevel: "minimal",
    fastFallback: true,
  },
  balanced: {
    models: ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash"],
    thinkingLevel: "minimal",
    fastFallback: true,
  },
  accurate: {
    models: ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"],
    thinkingLevel: "medium",
    fastFallback: false,
  },
};

// A lite model that drags still triggers the "Fast" fallback of the next model
// in the chain, so a single slow model can never hold the whole scan.
const FAILOVER_AFTER_MS = Math.max(5000, Number(process.env.SCAN_MODEL_FAILOVER_MS || 15000));

function resolveScanMode(value?: string): ScanMode {
  const mode = String(value || "").toLowerCase();
  if (mode === "fast" || mode === "balanced" || mode === "accurate") return mode;
  const fromEnv = String(process.env.SCAN_MODE || "").toLowerCase();
  if (fromEnv === "fast" || fromEnv === "balanced" || fromEnv === "accurate") return fromEnv as ScanMode;
  return "balanced";
}

// Model quirks: gemini-3.8-flash has no "minimal" level, and 2.5 models take a
// token budget instead of a level.
const MINIMAL_CAPABLE = /gemini-3\.(5|6|7)-flash|flash-lite|flash-preview/;

function thinkingConfigFor(model: string, level: string) {
  if (/^gemini-2\.5/.test(model)) {
    return level === "minimal" || level === "low" ? { thinkingBudget: 0 } : { thinkingBudget: 1024 };
  }
  const safeLevel = level === "minimal" && !MINIMAL_CAPABLE.test(model) ? "low" : level;
  return { thinkingLevel: safeLevel as any };
}

function getScanCandidates(mode: ScanMode): string[] {
  const available = getGeminiModelChain();
  const preferred = SCAN_MODE_PRESETS[mode].models.filter((m) => available.includes(m));
  const rest = available.filter((m) => !preferred.includes(m));
  return [...preferred, ...rest];
}

const GEMINI_RETRYABLE_STATUSES = new Set([500, 502, 503, 504]);
const GEMINI_FAILOVER_STATUSES = new Set([400, 404, 422]);

function toTimeoutError(model: string) {
  const timeoutError: any = new Error(`Gemini model ${model} timed out.`);
  timeoutError.status = 504;
  return timeoutError;
}

async function callGeminiModel(
  ai: any,
  params: any,
  model: string,
  thinkingLevel: string,
  timeoutMs = Number(process.env.GEMINI_TIMEOUT_MS || 60000)
) {
  const config = { ...params?.config, thinkingConfig: thinkingConfigFor(model, thinkingLevel) };

  const startedAt = Date.now();
  const request = ai.models.generateContent({ ...params, model, config });
  request
    .then(() => rememberSlowModel(model, Date.now() - startedAt))
    .catch(() => {});

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(toTimeoutError(model)), timeoutMs);
  });
  try {
    return await Promise.race([request, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callGeminiWithRetry(
  ai: any,
  params: any,
  options: {
    models?: string[];
    thinkingLevel?: string;
    maxRetries?: number;
    /** Start the next model in parallel if this one is still silent after N ms. */
    hedgeMs?: number;
  } = {}
) {
  const models = options.models ?? getGeminiModelChain();
  const thinkingLevel = options.thinkingLevel ?? "low";
  const maxRetries = options.maxRetries ?? 2;
  // Hard ceiling for the whole fallback chain, so a rate-limited key can never
  // turn one scan into a minute-long wait.
  const totalBudgetMs = Number(process.env.SCAN_TIMEOUT_MS || 75000);
  const chainStartedAt = Date.now();
  let lastError: any = null;

  for (let index = 0; index < models.length; index++) {
    const model = models[index];
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const spent = Date.now() - chainStartedAt;
      if (spent > totalBudgetMs) {
        const budgetError: any = new Error(
          `Scan exceeded ${Math.round(totalBudgetMs / 1000)}s (tried ${models.join(", ")}). Try Fast mode or retry later.`
        );
        budgetError.status = 504;
        throw budgetError;
      }
      try {
        // Give each attempt whatever budget is left, capped by GEMINI_TIMEOUT_MS.
        const attemptTimeout = Math.max(8000, Math.min(totalBudgetMs - spent, Number(process.env.GEMINI_TIMEOUT_MS || 60000)));
        const request = callGeminiModel(ai, params, model, thinkingLevel, attemptTimeout);

        // Hedging: if this model is still thinking after hedgeMs, fire the next
        // model too and take whichever answers first. Both answers are valid, so
        // this can only save time — the loser is simply ignored.
        const nextModel = models[index + 1];
        let hedgedTimer: ReturnType<typeof setTimeout> | undefined;
        let hedge: Promise<{ response: any; model: string }> | undefined;
        if (options.hedgeMs && nextModel) {
          hedge = new Promise((resolve, reject) => {
            hedgedTimer = setTimeout(() => {
              console.warn(`Model ${model} still running after ${options.hedgeMs}ms; starting ${nextModel} in parallel.`);
              const hedgeBudget = Math.max(8000, totalBudgetMs - (Date.now() - chainStartedAt));
              callGeminiModel(ai, params, nextModel, thinkingLevel, hedgeBudget).then(
                (response) => resolve({ response, model: nextModel }),
                reject
              );
            }, options.hedgeMs);
          });
        }

        try {
          const winner = hedge
            ? await Promise.race([
                request.then((response) => ({ response, model })),
                hedge,
              ])
            : { response: await request, model };
          if (winner.model !== model) {
            console.warn(`Gemini answered with hedged model ${winner.model}.`);
          }
          return winner.response;
        } finally {
          if (hedgedTimer) clearTimeout(hedgedTimer);
        }
      } catch (err: any) {
        lastError = err;
        const status = Number(err?.status ?? err?.code);
        const message = String(err?.message || err);
        console.warn(
          `Model ${model} attempt ${attempt}/${maxRetries} failed (${status || "no status"}):`,
          message.slice(0, 300)
        );
        // A rejected key is rejected by every model. Walking the rest of the
        // chain just adds a round trip per model, so fail fast.
        const authFailure =
          status === 401 ||
          status === 403 ||
          /api key not valid|invalid api key|unauthenticated|permission denied|unauthorized/i.test(message);
        if (authFailure) {
          throw err;
        }
        if (status === 429) {
          // Per-model quota. Retrying the same model in 600ms almost never
          // clears, so move to the next model right away.
          break;
        }
        if (GEMINI_FAILOVER_STATUSES.has(status) || status === 504) {
          // Deprecated/unavailable/bad-request/timeout: retrying the same model
          // only costs time, so move straight to the next one.
          if (status === 404) retiredModels.add(model);
          break;
        }
        if (GEMINI_RETRYABLE_STATUSES.has(status) && attempt < maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
          continue;
        }
        break;
      }
    }
  }

  const message = String(lastError?.message || "");
  if (/404|not found|no longer available/i.test(message)) {
    throw new Error(
      `Gemini model unavailable (tried: ${models.join(", ")}). Set GEMINI_MODELS in .env to a model your key can use — see https://ai.google.dev/gemini-api/docs/models. Detail: ${message}`
    );
  }
  throw lastError || new Error("All Gemini models are currently unavailable. Please try again in a moment.");
}

async function callOpenRouter(
  apiKey: string,
  messages: Array<{ role: string; content: any }>,
  model = DEFAULT_OPENROUTER_MODEL,
  endpointUrl = "https://openrouter.ai/api/v1/chat/completions",
  reasoningEffort: "low" | "medium" | "high" = "low"
): Promise<string> {
  const targetUrl = resolveOpenRouterEndpoint(endpointUrl);
  const selectedModel = resolveOpenRouterModel(model);
  const resp = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: selectedModel,
      messages,
      response_format: { type: "json_object" },
      // OpenRouter's unified reasoning control; providers that don't support it
      // ignore the field instead of failing the request.
      reasoning: { effort: reasoningEffort },
    }),
  });

  const data: any = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error?.message || `OpenRouter API error (${resp.status})`);
  }
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("OpenRouter returned an empty response.");
  }
  return content;
}

const scanResponseSchema = {
  type: Type.OBJECT,
  properties: {
    scannedMatches: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          league: { type: Type.STRING },
          time: { type: Type.STRING },
          homeTeam: { type: Type.STRING },
          awayTeam: { type: Type.STRING },
          handicap: { type: Type.STRING },
          awayOdds: { type: Type.STRING },
          homeHasArrow: { type: Type.BOOLEAN },
          awayHasArrow: { type: Type.BOOLEAN },
          goalLine: { type: Type.STRING },
          goalDown: { type: Type.STRING },
          overOdds: { type: Type.STRING },
          underOdds: { type: Type.STRING },
          prevHandicap: { type: Type.STRING },
          prevAwayOdds: { type: Type.STRING },
          prevGoalLine: { type: Type.STRING },
          prevGoalDown: { type: Type.STRING },
          prevOverOdds: { type: Type.STRING },
          prevUnderOdds: { type: Type.STRING },
        },
        // `required` is a *strong* hint for Gemini: optional keys are routinely
        // dropped from the output, which is why G ↓ used to come back empty.
        // Every column the table shows must be required.
        required: [
          "league",
          "time",
          "homeTeam",
          "awayTeam",
          "handicap",
          "goalLine",
          "goalDown",
          "awayOdds",
          "homeHasArrow",
          "awayHasArrow",
          "prevHandicap",
          "prevAwayOdds",
          "prevGoalLine",
          "prevGoalDown",
        ],
      },
    },
  },
  required: ["scannedMatches"],
};

const compareResponseSchema = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    matches: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          time: { type: Type.STRING },
          homeTeam: { type: Type.STRING },
          awayTeam: { type: Type.STRING },
          local: {
            type: Type.OBJECT,
            properties: {
              handicap: { type: Type.STRING },
              homeOdds: { type: Type.STRING },
              awayOdds: { type: Type.STRING },
              goalLine: { type: Type.STRING },
              overOdds: { type: Type.STRING },
              underOdds: { type: Type.STRING },
            },
            required: ["handicap", "homeOdds", "awayOdds"],
          },
          online: {
            type: Type.OBJECT,
            properties: {
              handicap: { type: Type.STRING },
              homeOdds: { type: Type.STRING },
              awayOdds: { type: Type.STRING },
              goalLine: { type: Type.STRING },
              overOdds: { type: Type.STRING },
              underOdds: { type: Type.STRING },
            },
            required: ["handicap", "homeOdds", "awayOdds"],
          },
          status: { type: Type.STRING },
          hasDiscrepancy: { type: Type.BOOLEAN },
          discrepancyNote: { type: Type.STRING },
        },
        required: ["id", "time", "homeTeam", "awayTeam", "local", "online", "status", "hasDiscrepancy", "discrepancyNote"],
      },
    },
  },
  required: ["summary", "matches"],
};

/**
 * Builds the Express app and returns it without listening.
 *
 * Split out from the listener so the same routes can be served by a plain
 * `node server.js` locally and by a serverless handler on Vercel, which
 * owns the socket and must never call `listen()` itself. No route,
 * prompt or parser changes — only where the app is handed off.
 */
export async function createApp(
  options: { devMiddleware?: boolean; apiOnly?: boolean } = {}
) {
  const app = express();
  const port = process.env.PORT || 3000;

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      hasGeminiKey: Boolean(resolveGeminiKey()),
      hasOpenRouterKey: Boolean(resolveOpenRouterKey()),
    });
  });

  // API endpoint to verify an API key / endpoint without spending a generation request
  app.post("/api/test-connection", async (req, res) => {
    try {
      const { apiProvider = "gemini", customApiKey, openRouterEndpoint, openRouterModel } = req.body as {
        apiProvider?: ApiProvider;
        customApiKey?: string;
        openRouterEndpoint?: string;
        openRouterModel?: string;
      };

      if (apiProvider === "openrouter") {
        const key = resolveOpenRouterKey(customApiKey);
        if (!key) {
          return res.status(400).json({
            error: "OpenRouter API Key မရှိသေးပါ။ Key ထည့်ပါ (သို့မဟုတ် .env တွင် OPENROUTER_API_KEY ထည့်ပါ)။",
          });
        }

        const endpoint = resolveOpenRouterEndpoint(openRouterEndpoint);
        const parsed = new URL(endpoint);
        const isOpenRouterHost = /(^|\.)openrouter\.ai$/i.test(parsed.hostname);
        const testUrl = isOpenRouterHost
          ? `${parsed.origin}/api/v1/key`
          : endpoint.replace(/\/chat\/completions\/?$/, "/models");

        const probe = await fetch(testUrl, {
          headers: { Authorization: `Bearer ${key}` },
        });
        const data: any = await probe.json().catch(() => ({}));

        if (!probe.ok) {
          return res.status(400).json({
            error: data?.error?.message || `Endpoint rejected the key (HTTP ${probe.status}).`,
          });
        }

        return res.json({
          ok: true,
          provider: "openrouter",
          message: isOpenRouterHost
            ? "OpenRouter key is valid and the endpoint is reachable."
            : "Custom endpoint is reachable and accepted the key.",
          model: resolveOpenRouterModel(openRouterModel),
        });
      }

      const key = resolveGeminiKey(customApiKey);
      if (!key) {
        return res.status(400).json({
          error: "Gemini API Key မရှိသေးပါ။ Key ထည့်ပါ (သို့မဟုတ် .env / .env.local တွင် GEMINI_API_KEY ထည့်ပါ)။",
        });
      }

      const probe = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=1`,
        { headers: { "x-goog-api-key": key } }
      );
      const data: any = await probe.json().catch(() => ({}));
      if (!probe.ok) {
        return res.status(400).json({
          error: data?.error?.message || `Gemini rejected the key (HTTP ${probe.status}).`,
        });
      }

      const availableModels: string[] = Array.isArray(data.models)
        ? data.models.map((m: any) => String(m?.name || "").replace(/^models\//, ""))
        : [];
      return res.json({
        ok: true,
        provider: "gemini",
        message: "Gemini API key is valid.",
        defaultModelAvailable: resolveGeminiModels().some((m) => availableModels.includes(m)),
        availableModels: resolveGeminiModels().map((m) => ({ model: m, available: availableModels.includes(m) })),
      });
    } catch (err: any) {
      console.error("Connection test error:", err);
      try {
        const apiError = toApiError(err);
        return res.status(apiError.status).json({ error: apiError.message });
      } catch (innerErr: any) {
        return res.status(500).json({ error: innerErr?.message || err?.message || "Internal server error during connection test." });
      }
    }
  });

  // API endpoint to scan individual sheet (Local or Online)
  app.post("/api/scan-sheet", async (req, res) => {
    try {
      const { image, text, type, customApiKey, apiProvider = "gemini", openRouterEndpoint, openRouterModel, scanMode } = req.body as {
        image?: string | null;
        text?: string;
        type?: string;
        customApiKey?: string;
        apiProvider?: ApiProvider;
        openRouterEndpoint?: string;
        openRouterModel?: string;
        scanMode?: string;
      };

      const scanStartedAt = Date.now();
      const mode = resolveScanMode(scanMode);
      const preset = SCAN_MODE_PRESETS[mode];
      const geminiThinkingLevel = preset.thinkingLevel;
      const openRouterEffort: "low" | "medium" | "high" =
        geminiThinkingLevel === "high" ? "high" : geminiThinkingLevel === "medium" ? "medium" : "low";

      const sheetType = type === "online" ? "online" : type === "local" ? "local" : null;
      if (!sheetType) {
        return res.status(400).json({ error: "Invalid sheet type. Must be 'local' or 'online'." });
      }

      if (!image && (!text || !text.trim())) {
        return res.status(400).json({ error: "Please provide image or text to scan." });
      }

      const localPrompt = `You are an expert sports betting OCR parser specializing in traditional Burmese football odds sheets (ကြေးစာရွက်).
Thoroughly and meticulously parse EVERY single match visible in this printed LOCAL sheet:
- league: Exact tournament/league name (e.g. UEFA Champions League, English Premier League, Indonesian Super League).
- time: Match time (e.g. 12:15, 02:30, 10-12-2026 12:15 AM).
- homeTeam: Exact Home team name (Burmese or English as written).
- awayTeam: Exact Away team name (Burmese or English as written).
- handicap: Body 1 — the LEFT "Body" column, printed on the SAME SIDE as the arrow. It belongs to the team carrying the "↑" (e.g. "1 -70", "= -35", "2 +50", "-0.5", "0/0.5"). Preserve the exact Burmese or decimal notation shown. This cell is often blank for rows whose arrow is on the right side.
- awayOdds: Body 2 — the RIGHT "Body" column, printed on the side WITHOUT the arrow. It belongs to the team that has NO "↑" (e.g. "1 +50", "2 +30"). This cell is often blank for rows whose arrow is on the left side.
- goalLine: The "G ↑" column — the FAR-LEFT column of the sheet (e.g. "3 -50", "3 =", "2 -"). It belongs to the team marked with "↑". REQUIRED: "" only when that cell is visually empty.
- goalDown: The "G ↓" column — the FAR-RIGHT column of the sheet (e.g. "3 +30", "3 -", "2 +90"). It belongs to the OTHER team (the one without "↑"). REQUIRED: "" only when that cell is visually empty.
- overOdds / underOdds: This sheet has NO separate Over/Under column — always return "".
- homeHasArrow: true when the HOME team (left-hand team cell) carries the "↑", otherwise false.
- awayHasArrow: true when the AWAY team (right-hand team cell) carries the "↑", otherwise false. (If neither team carries "↑", both are false.)
- prevHandicap / prevAwayOdds / prevGoalLine / prevGoalDown: ONLY for updated sheets.

THE COLUMN ORDER IS FIXED — read the sheet strictly left to right:
  G ↑ | Body | team | time | team | Body | G ↓
The "↑" is printed immediately BEFORE one of the two team names, and the arrow MOVES FROM ROW TO ROW: some rows carry it on the left team, others on the right team. One row through the sheet therefore looks like this:

  3 -50 | 1 -70 | ↑အယ်ခမာ   | 12:15 | စတမ်းဂရုပ် | 1 +50 | 3 +30      ← arrow LEFT
  3 +60 | = -60 | ↑မာဆေး    | 12:15 | ဆယ်တာဘိဂို | = +40 | 3 -80      ← arrow LEFT
  3 -10 | 1 -50 | ဘီလီစတုန်း | 12:15 | ပွဲလှ      | ↑1 +30 | 3 -10      ← arrow RIGHT
          2 -60 |           | 12:15 | ↑ဂျူဗင်တပ်  | 2 +40 |            ← arrow RIGHT (bodies swapped)

Rules:
  - "↑" on the LEFT team → goalLine (G ↑) = far-left, handicap (Body 1) = left Body, awayOdds (Body 2) = right Body, goalDown (G ↓) = far-right, homeHasArrow = true, awayHasArrow = false.
  - "↑" on the RIGHT team → goalDown (G ↓) = far-RIGHT, awayOdds (Body 2) = right Body, handicap (Body 1) = left Body, goalLine (G ↑) = far-left, homeHasArrow = false, awayHasArrow = true.
  - No "↑" on either team (e.g. true level ball "= -10" / "= -10") → homeHasArrow = false, awayHasArrow = false.
  - Never assume the arrow is always on one side: check every row individually.
  - The far-left G ↑ and the far-right G ↓ are two different numbers. Never merge them, never leave goalDown empty when the sheet prints a value.

EVERY ROW MUST CONTAIN ALL OF THESE KEYS: league, time, homeTeam, awayTeam, handicap, goalLine, goalDown, awayOdds, homeHasArrow, awayHasArrow, prevHandicap, prevAwayOdds, prevGoalLine, prevGoalDown.
Omitting a key is worse than returning "": a missing key is treated as a bug. Always read BOTH the far-left G ↑ and the far-right G ↓ for every single row.

READING THE PRICE-UPDATE MARKUP (very important):
- A price written in RED was updated after ~5:30pm. The BLACK price struck through (~~strikethrough~~) next to it is the ORIGINAL price.
  Put the NEW (red) value in handicap/awayOdds/goalLine/goalDown and the OLD (struck-through) value in the matching prev* field.
- A value with no strikethrough and no red colour did NOT change: leave the prev* field empty ("").
- Never mix up the two: red → current field, struck-through → prev* field.

CRITICAL ACCURACY RULES:
- Never swap Home and Away teams or swap Body (Handicap) with Goal Line (G).
- Preserve signs (+, -, =) accurately.
- The "↑" sits immediately BEFORE its team's name (e.g. "↑အယ်ခမာ" — the arrow is printed to the LEFT of the team). That team owns the LEFT Body column (handicap) and the far-left "G ↑" (goalLine). The team WITHOUT the arrow owns the RIGHT Body column (awayOdds) and the far-right "G ↓" (goalDown).
- Because the arrow already tells you which side carries the price, the opposite Body cell of that row is normally BLANK. Never invent a value for a blank Body cell and never copy a Body value across to the other side.
- The far-left "G ↑" value and the far-right "G ↓" value are DIFFERENT numbers for the same row. Never copy G ↑ into overOdds/underOdds, and never leave goalDown empty when the sheet shows a value.
- Read the row from LEFT to RIGHT and from RIGHT to LEFT separately: the far-right "G ↓" column is the narrowest column of the sheet and is easy to skip.
  Worked examples (exact column order: G ↑ | Body | ↑ team | time | team | Body | G ↓):
    "3 -50 | 1 -70 | ↑အယ်ခမာ | 12:15 | စတမ်းဂရုပ် | 1 +50 | 3 +30"
      → arrow on the LEFT team, so: homeTeam="အယ်ခမာ", awayTeam="စတမ်းဂရုပ်",
        goalLine="3 -50", handicap="1 -70", awayOdds="1 +50", goalDown="3 +30", homeHasArrow=true, awayHasArrow=false
    "3 +60 | = -60 | ↑မာဆေး | 12:15 | ဆယ်တာဘိဂို | = +40 | 3 -80"
      → goalLine="3 +60", handicap="= -60", awayOdds="= +40", goalDown="3 -80", homeHasArrow=true, awayHasArrow=false
    "3 -10 | 1 -50 | ဘီလီစတုန်း | 12:15 | ပွဲလှ | ↑ 1 +30 | 3 -10"  (arrow on the RIGHT team)
      → arrow on ပွဲလှ, so: homeTeam="ဘီလီစတုန်း", awayTeam="ပွဲလှ",
        goalLine="3 -10", handicap="1 -50", awayOdds="1 +30", goalDown="3 -10", homeHasArrow=false, awayHasArrow=true
- Return ONLY valid JSON with key "scannedMatches".`;

      /**
       * Online betting sites quote direct single prices (ဒဲ့ကြေး) for both Body
       * and Over/Under, laid out as two stacked lines per fixture. We store them
       * into the SAME 7-column table schema as Local:
       *   Home upper team → Body 1 (handicap) filled, Body 2 (awayOdds) = "", homeHasArrow = true
       *   Away upper team → Body 1 (handicap) = "", Body 2 (awayOdds) filled, awayHasArrow = true
       *   Over/Under line → G ↑ (goalLine) filled, G ↓ (goalDown) = ""
       */
      const onlinePrompt = `You are an expert sports betting OCR parser. Parse EVERY fixture visible in this ONLINE betting-site screenshot into the same 7-column table layout used for the Local sheet.

The online site lists each fixture as a PAIR of stacked lines inside a dark block:

  line 1 (teams):   [home team]        [home Body price?]        [away team]        [away Body price?]
  line 2 (goals):   Over               [Goal Over/Under price]   Under

HOW THE SITE SHOWS DIRECT ODDS (ဒဲ့ပေါက်ကြေး) & THE UPPER TEAM (အပေါ်အသင်း / ↑):
- Every fixture shows ONE direct Body price on Line 1, sitting immediately AFTER the upper team (အပေါ်အသင်း):
  1) Price printed BETWEEN the two teams (right after the LEFT / Home team):
     Example: "အင်တာမီလန်        2 +65        တိုရီနို        (blank)"
     → HOME team (အင်တာမီလန်) is the upper team (↑)!
     → homeHasArrow = true, awayHasArrow = false
     → handicap (Body 1) = "2 +65"
     → awayOdds (Body 2) = ""
  2) Price printed on the FAR RIGHT (right after the RIGHT / Away team):
     Example: "လာဇီယို        (blank)        ရိုးမား        = -65"
     → AWAY team (ရိုးမား) is the upper team (↑)!
     → homeHasArrow = false, awayHasArrow = true
     → handicap (Body 1) = ""
     → awayOdds (Body 2) = "= -65"   (KEEP the "=" sign verbatim! Do NOT strip "="!)
- Every fixture shows ONE direct Goal Over/Under price in the middle of Line 2 ("Over   [value]   Under"):
     Example: "Over        3 +10        Under"
     → goalLine (G ↑) = "3 +10"
     → goalDown (G ↓) = ""           (ALWAYS empty for online sheets!)
     → overOdds = "3 +10", underOdds = ""

Field mapping:
- league: Tournament title on its own grey banded header row (e.g. "Italy Serie A", "Spanish La Liga", "France Ligue 1", "English Premier League"). Applies to every fixture below it until the next league header row appears. Ignore star icons.
- time: Clock ONLY, extracted from "ပွဲချိန် : DD-MM-YYYY H:MM PM" → return ONLY "6:00 PM", "7:30 PM", "8:30 PM". DROP "ပွဲချိန် :" and DROP the date.
- homeTeam: Exact LEFT team name (Burmese/English as written, e.g. "လာဇီယို", "အက်သလက်တီကို", "ဆန်းဒါးလန်း", "AFC ဘုန်းမောက်").
- awayTeam: Exact RIGHT team name (e.g. "ရိုးမား", "ဗလန်စီယာ", "နော်တင်ဟမ်ဖောရက်", "တိုရီနို").
- handicap (Body 1): Filled ONLY when the Body price is printed BETWEEN Home and Away (Home is upper team). Otherwise "".
- awayOdds (Body 2): Filled ONLY when the Body price is printed on the FAR RIGHT after Away (Away is upper team). Keep "=" verbatim (e.g. "= -65", "= -30"). Otherwise "".
- homeHasArrow: true when Body 1 (handicap) has the price; false otherwise.
- awayHasArrow: true when Body 2 (awayOdds) has the price; false otherwise.
- goalLine (G ↑): The yellow number in the middle of the "Over ... Under" line (e.g. "3 +10", "3 +65", "2 -25", "2 -15", "3 +80", "3 -55").
- goalDown (G ↓): ALWAYS "" for online screenshots.
- overOdds: Same value as goalLine.
- underOdds: ALWAYS "".
- prevHandicap / prevAwayOdds / prevGoalLine / prevGoalDown: ALWAYS "".

WORKED EXAMPLES FROM REAL SCREENSHOTS:
1) Italy Serie A | ပွဲချိန် : 13-12-2026 6:00 PM
   Line 1: "လာဇီယို  |  (blank)  |  ရိုးမား  |  = -65"
   Line 2: "Over     |  3 +10    |  Under"
   → league="Italy Serie A", time="6:00 PM", homeTeam="လာဇီယို", awayTeam="ရိုးမား",
     handicap="", awayOdds="= -65", homeHasArrow=false, awayHasArrow=true,
     goalLine="3 +10", goalDown="", overOdds="3 +10", underOdds=""

2) Spanish La Liga | ပွဲချိန် : 13-12-2026 7:30 PM
   Line 1: "အက်သလက်တီကို  |  1 -55  |  ဗလန်စီယာ  |  (blank)"
   Line 2: "Over          |  3 +65  |  Under"
   → league="Spanish La Liga", time="7:30 PM", homeTeam="အက်သလက်တီကို", awayTeam="ဗလန်စီယာ",
     handicap="1 -55", awayOdds="", homeHasArrow=true, awayHasArrow=false,
     goalLine="3 +65", goalDown="", overOdds="3 +65", underOdds=""

3) English Premier League | ပွဲချိန် : 13-12-2026 8:30 PM
   Line 1: "ဆန်းဒါးလန်း  |  (blank)  |  နော်တင်ဟမ်ဖောရက်  |  = -65"
   Line 2: "Over        |  2 -15    |  Under"
   → league="English Premier League", time="8:30 PM", homeTeam="ဆန်းဒါးလန်း", awayTeam="နော်တင်ဟမ်ဖောရက်",
     handicap="", awayOdds="= -65", homeHasArrow=false, awayHasArrow=true,
     goalLine="2 -15", goalDown="", overOdds="2 -15", underOdds=""

4) Italy Serie A | ပွဲချိန် : 13-12-2026 8:30 PM
   Line 1: "အင်တာမီလန်  |  2 +65  |  တိုရီနို  |  (blank)"
   Line 2: "Over       |  3 -55  |  Under"
   → league="Italy Serie A", time="8:30 PM", homeTeam="အင်တာမီလန်", awayTeam="တိုရီနို",
     handicap="2 +65", awayOdds="", homeHasArrow=true, awayHasArrow=false,
     goalLine="3 -55", goalDown="", overOdds="3 -55", underOdds=""

EVERY ROW MUST CONTAIN ALL OF THESE KEYS: league, time, homeTeam, awayTeam, handicap, awayOdds, homeHasArrow, awayHasArrow,
goalLine, goalDown, overOdds, underOdds, prevHandicap, prevAwayOdds, prevGoalLine, prevGoalDown.

CRITICAL ACCURACY RULES:
- Never swap the left (Home) and right (Away) team names.
- Never put an Away far-right price (like "= -65") into Body 1 (handicap) — it MUST go into Body 2 (awayOdds) with awayHasArrow=true.
- Never put a Home middle price (like "2 +65") into Body 2 (awayOdds) — it MUST go into Body 1 (handicap) with homeHasArrow=true.
- Never strip "=" from "= -65" or "= -30". Preserve signs (=, +, -) and digits verbatim.
- Copy numbers verbatim: "3 +10" stays "3 +10", "3 +65" stays "3 +65", "2 -25" stays "2 -25". Never add, round, or recalculate any number.
- "Over" and "Under" are labels, NOT team names.
- Read EVERY fixture in the screenshot from top to bottom; do not skip any row.
- Return ONLY valid JSON with key "scannedMatches".`;

      /** Printed sheets and betting-screen screenshots share only the league,
       *  time and team names, so each layout gets its own instructions. */
      const prompt = sheetType === "online" ? onlinePrompt : localPrompt;

      let rawResponseText = "";

      if (apiProvider === "openrouter") {
        const openRouterKey = resolveOpenRouterKey(customApiKey);
        if (!openRouterKey) {
          return res.status(400).json({
            error: "OpenRouter API Key မရှိသေးပါ။ Settings တွင် API Key ထည့်သွင်းပါ (သို့မဟုတ် .env တွင် OPENROUTER_API_KEY ထည့်ပါ)။",
          });
        }

        const contentParts: any[] = [{ type: "text", text: prompt }];
        if (image) {
          contentParts.push({ type: "image_url", image_url: { url: image } });
        }
        if (text && text.trim()) {
          contentParts.push({ type: "text", text: `${sheetType.toUpperCase()} text notes:\n${text}` });
        }

        rawResponseText = await callOpenRouter(
          openRouterKey,
          [
            {
              role: "system",
              content: "You are an expert OCR parser for football odds sheets. Output ONLY valid JSON.",
            },
            { role: "user", content: contentParts },
          ],
          resolveOpenRouterModel(openRouterModel),
          openRouterEndpoint,
          openRouterEffort
        );
        console.log(`[scan ${sheetType}/${mode}] completed via ${apiProvider} in ${Date.now() - scanStartedAt}ms`);
      } else {
        const geminiKey = resolveGeminiKey(customApiKey);
        if (!geminiKey) {
          return res.status(400).json({
            error: "Gemini API Key မရှိသေးပါ။ Settings တွင် API Key ထည့်သွင်းပါ (သို့မဟုတ် .env / .env.local တွင် GEMINI_API_KEY ထည့်ပါ)။",
          });
        }

        const { GoogleGenAI } = await import("@google/genai");
        const ai = new GoogleGenAI({ apiKey: geminiKey });
        const contents: any[] = [{ text: prompt }];

        if (image) {
          const mimeMatch = image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
          const base64Data = image.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
          contents.push({
            inlineData: {
              mimeType: mimeMatch ? mimeMatch[1] : "image/png",
              data: base64Data,
            },
          });
          contents.push({ text: `[Above is ${sheetType.toUpperCase()} ODDS SHEET]` });
        }

        if (text && text.trim()) {
          contents.push({ text: `${sheetType.toUpperCase()} text notes:\n${text}` });
        }

        const response = await callGeminiWithRetry(
          ai,
          {
            contents: { parts: contents },
            config: {
              responseMimeType: "application/json",
              responseSchema: scanResponseSchema,
              systemInstruction:
                "You are an expert OCR parser for football odds sheets. Extract league titles, time, teams, body, G, and odds accurately into structured JSON.",
            },
          },
          {
            models: getScanCandidates(mode),
            thinkingLevel: geminiThinkingLevel,
            hedgeMs: preset.fastFallback ? FAILOVER_AFTER_MS : undefined,
          }
        );

        rawResponseText = response.text || "";
        console.log(
          `[scan ${sheetType}/${mode}] completed via gemini in ${Date.now() - scanStartedAt}ms ` +
            `(thoughts: ${(response as any)?.usageMetadata?.thoughtsTokenCount ?? 0} tokens)`
        );
      }

      const parsed = parseJsonStrict(rawResponseText, `${sheetType} sheet scan`);
      if (!Array.isArray(parsed.scannedMatches)) {
        parsed.scannedMatches = [];
      }
      const cleanClockOnly = (raw: unknown): string => {
        const value = String(raw ?? "").trim();
        if (!value) return "";
        const withoutLabel = value.replace(/^[^:\d]*:\s*/, "").trim() || value;
        const clock = withoutLabel.replace(/\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/g, " ").replace(/\s+/g, " ").trim();
        return clock || withoutLabel;
      };

      // Normalize every scanned row into the exact 7-column table schema.
      parsed.scannedMatches = parsed.scannedMatches.map((r: any) => {
        let handicap = String(r?.handicap ?? "").trim();
        let awayOdds = String(r?.awayOdds ?? "").trim();
        let goalLine = String(r?.goalLine ?? "").trim();
        let goalDown = String(r?.goalDown ?? "").trim();
        let overOdds = String(r?.overOdds ?? "").trim();
        let underOdds = String(r?.underOdds ?? "").trim();
        let homeHasArrow = r?.homeHasArrow === true || r?.homeHasArrow === "true";
        let awayHasArrow = r?.awayHasArrow === true || r?.awayHasArrow === "true";
        const time = sheetType === "online" ? cleanClockOnly(r?.time) : String(r?.time ?? "").trim();

        if (sheetType === "online") {
          // Guard against a model placing the single direct Body price in the wrong Body column.
          if (awayHasArrow && !awayOdds && handicap) {
            awayOdds = handicap;
            handicap = "";
          } else if (homeHasArrow && !handicap && awayOdds) {
            handicap = awayOdds;
            awayOdds = "";
          }

          if (handicap && !awayOdds) {
            homeHasArrow = true;
            awayHasArrow = false;
          } else if (awayOdds && !handicap) {
            homeHasArrow = false;
            awayHasArrow = true;
          }

          // Online Over/Under is a direct price → display in G ↑ (goalLine), keep G ↓ empty.
          if (!goalLine && overOdds) {
            goalLine = overOdds;
          }
          overOdds = goalLine;
          underOdds = "";
          goalDown = "";
        } else {
          overOdds = "";
          underOdds = "";
          if (awayHasArrow) {
            homeHasArrow = false;
          }
        }

        const arrowPicked = homeHasArrow || awayHasArrow;

        return {
          league: String(r?.league ?? "").trim(),
          time,
          homeTeam: String(r?.homeTeam ?? "").trim(),
          awayTeam: String(r?.awayTeam ?? "").trim(),
          handicap,
          homeOdds: String(r?.homeOdds ?? "").trim(),
          awayOdds,
          homeHasArrow,
          awayHasArrow,
          arrowPicked,
          goalLine,
          goalDown,
          overOdds,
          underOdds,
          prevHandicap: String(r?.prevHandicap ?? "").trim(),
          prevAwayOdds: String(r?.prevAwayOdds ?? "").trim(),
          prevGoalLine: String(r?.prevGoalLine ?? "").trim(),
          prevGoalDown: String(r?.prevGoalDown ?? "").trim(),
        };
      });

      const goalDownCount = parsed.scannedMatches.filter((r: any) => r.goalDown).length;
      if (sheetType === "local") {
        const missingGoalDown = parsed.scannedMatches.length - goalDownCount;
        if (missingGoalDown > 0) {
          console.warn(
            `[scan ${sheetType}/${mode}] ${missingGoalDown}/${parsed.scannedMatches.length} rows had no G ↓ value ` +
              `(model omitted it or the cell was blank)`
          );
        }
      }
      parsed.scanDebug = {
        rows: parsed.scannedMatches.length,
        goalDownFilled: goalDownCount,
        goalUpFilled: parsed.scannedMatches.filter((r: any) => r.goalLine).length,
      };
      return res.json(parsed);
    } catch (err: any) {
      console.error("Scan error:", err);
      const apiError = toApiError(err);
      return res.status(apiError.status).json({ error: apiError.message });
    }
  });

  // API endpoint to compare verified/scanned sheets
  app.post("/api/compare-scanned", async (req, res) => {
    try {
      const {
        localScanned,
        onlineScanned,
        customApiKey,
        apiProvider = "gemini",
        openRouterEndpoint,
        openRouterModel,
        language = "mm",
      } = req.body as {
        localScanned?: any[];
        onlineScanned?: any[];
        customApiKey?: string;
        apiProvider?: ApiProvider;
        openRouterEndpoint?: string;
        openRouterModel?: string;
        language?: "mm" | "en";
      };

      if (!Array.isArray(localScanned) || localScanned.length === 0) {
        return res.status(400).json({ error: "Local scanned matches are required as baseline." });
      }
      if (!Array.isArray(onlineScanned) || onlineScanned.length === 0) {
        return res.status(400).json({ error: "Online scanned matches are required to compare." });
      }

      const analysisLang = language === "en" ? "English" : "Burmese";
      const compareStartedAt = Date.now();

      const prompt = `You are an expert football odds analyst familiar with both Myanmar traditional handicap notation (ကြေးစာရွက်: "=", "1 -50", "2 +30", Goal line "3 -20") and international/555mix Asian Handicap & decimal odds ("-0.5", "0/0.5", "2.5/3", "0.92").

You are given verified scanned data for LOCAL ODDS SHEET (Baseline / အတည်) and ONLINE WEBSITE ODDS.

Local Scanned Data (BASELINE):
${JSON.stringify(localScanned, null, 2)}

Online Scanned Data:
${JSON.stringify(onlineScanned, null, 2)}

Myanmar Odds & Stored Table Rules:
- Both Local and Online rows use the same 7-column table schema:
  - handicap = Body 1 (Home team side Body price)
  - awayOdds = Body 2 (Away team side Body price)
  - arrowPicked + awayHasArrow = which team carries "↑" (the upper / favorite team, အပေါ်အသင်း):
    - arrowPicked=true, awayHasArrow=false → HOME team is upper team (↑)
    - arrowPicked=true, awayHasArrow=true  → AWAY team is upper team (↑)
  - goalLine = G ↑ (Goal Over / direct Goal line)
  - goalDown = G ↓ (Goal Under on Local; empty on Online because Online quotes a direct single Over/Under line in goalLine)
- On Online sheets, Body is quoted directly (ဒဲ့ပေါက်): ONLY the upper team's Body cell is filled (Body 1 if Home is upper, Body 2 if Away is upper), and Goal Over/Under is quoted directly in goalLine (G ↑).
- "=" means 0 (level ball / သရေ). "= +50" means level ball with +50% win/loss payout; "= -50" means level ball giving -50% water.
- "1 -50" means giving 1 goal with -50% water; "1 +50" means giving 1 goal with +50% water.
- Goal line "3 -20" means 3 goals with -20% water.
- Compare both Body (upper team + handicap/water) AND Goal Line (G ↑ / G ↓) differences between Local and Online.
- Match team names even if spelling differs slightly between Local and Online (e.g. "ဗလန်စီယာ" vs "ဘလန်ချီယာ", "အာဆင်နယ်" vs "Arsenal").

Your task:
1. Match each Local match with its corresponding Online match (if not found in Online, set status to "UNMATCHED_ONLINE" and hasDiscrepancy: false or note clearly).
2. Treat Local as the absolute baseline.
3. Compare BOTH Body (handicap/homeOdds/awayOdds) AND Goal Line (goalLine/overOdds/underOdds).
4. Set "hasDiscrepancy": true if there is a meaningful line or payout discrepancy between Local and Online, and explain clearly in ${analysisLang} which side has value (e.g. Local body vs Online body, Goal line difference).
5. Write "summary" in ${analysisLang}.

Return ONLY valid JSON matching this structure:
{
  "summary": "Overall analysis summary",
  "matches": [
    {
      "id": "1",
      "time": "03:00",
      "homeTeam": "Arsenal",
      "awayTeam": "Liverpool",
      "local": {
        "handicap": "1 -50",
        "homeOdds": "1 -50",
        "awayOdds": "1 +30",
        "goalLine": "3 -20",
        "overOdds": "3 -20",
        "underOdds": "3 +10"
      },
      "online": {
        "handicap": "-0.75",
        "homeOdds": "0.90",
        "awayOdds": "0.98",
        "goalLine": "2.75",
        "overOdds": "0.88",
        "underOdds": "0.96"
      },
      "status": "MATCHED",
      "hasDiscrepancy": true,
      "discrepancyNote": "Detailed comparison note for both Body and Goal Line"
    }
  ]
}`;

      let rawResponseText = "";

      if (apiProvider === "openrouter") {
        const openRouterKey = resolveOpenRouterKey(customApiKey);
        if (!openRouterKey) {
          return res.status(400).json({
            error: "OpenRouter API Key မရှိသေးပါ။ Settings တွင် API Key ထည့်သွင်းပါ (သို့မဟုတ် .env တွင် OPENROUTER_API_KEY ထည့်ပါ)။",
          });
        }

        rawResponseText = await callOpenRouter(
          openRouterKey,
          [
            {
              role: "system",
              content: `You are an expert sports betting analyst. Compare local baseline against online odds and output valid JSON in ${analysisLang}.`,
            },
            { role: "user", content: prompt },
          ],
          resolveOpenRouterModel(openRouterModel),
          openRouterEndpoint
        );
      } else {
        const geminiKey = resolveGeminiKey(customApiKey);
        if (!geminiKey) {
          return res.status(400).json({
            error: "Gemini API Key မရှိသေးပါ။ Settings တွင် API Key ထည့်သွင်းပါ (သို့မဟုတ် .env / .env.local တွင် GEMINI_API_KEY ထည့်ပါ)။",
          });
        }

        const { GoogleGenAI } = await import("@google/genai");
        const ai = new GoogleGenAI({ apiKey: geminiKey });
        const response = await callGeminiWithRetry(
          ai,
          {
            contents: prompt,
            config: {
              responseMimeType: "application/json",
              responseSchema: compareResponseSchema,
              systemInstruction: `You are an expert sports betting analyst. Compare local baseline against online odds and output valid JSON in ${analysisLang}.`,
            },
          },
          // Comparing whole sheets needs more reasoning than plain extraction.
          { thinkingLevel: "medium" }
        );

        rawResponseText = response.text || "";
      }

      const parsed = parseJsonStrict(rawResponseText, "odds comparison");
      if (!Array.isArray(parsed.matches)) {
        parsed.matches = [];
      }
      console.log(`[compare] completed in ${Date.now() - compareStartedAt}ms`);
      return res.json(parsed);
    } catch (err: any) {
      console.error("Comparison error:", err);
      const apiError = toApiError(err);
      return res.status(apiError.status).json({ error: apiError.message });
    }
  });

  // Vite is never imported here, not even lazily.
  //
  // A bundler follows an `await import("vite")` and pulls the whole of
  // Vite into its output, native Rust binaries and all. On a build host
  // with no matching binary the bundle fails before a single route
  // exists — that is where "Cannot find native binding" and "Could not
  // resolve @vitejs/devtools/config" came from, and why every Vercel
  // deployment after the first was blocked.
  //
  // So the dev middleware is injected by the caller: `index.server.ts`
  // adds it and owns the listener, `api/index.ts` does neither.
  if (!options.devMiddleware) {
    // On a serverless host only `/api/*` reaches this app, and the
    // platform serves the built SPA itself. Mounting the static handler
    // there would point at a dist/ that is not part of the function, and
    // worse, the upload tracer treats `path.resolve(__dirname, "dist")`
    // as a literal it must ship: it then walks the whole build output
    // and the trace balloons from 3 files to 371. Locally this is what
    // serves the app, so it stays. The name is assembled at runtime both
    // to keep the tracer out of dist/ and to keep this file honest about
    // there being no such directory on the platform.
    if (!process.env.VERCEL && !options.apiOnly) {
      const buildDir = ["d", "i", "s", "t"].join("");
      app.use(express.static(path.resolve(__dirname, buildDir)));
      app.get("*", (_req, res) => {
        res.sendFile(path.resolve(__dirname, buildDir, "index.html"));
      });

      app.listen(Number(port), "0.0.0.0", () => {
        console.log(`Server running at http://localhost:${port}`);
      });
    }
  }

  return app;
}

/**
 * Local development entry point, imported by `index.server.ts`.
 *
 * This is the only place that loads Vite, and it is reached only by
 * `npm run dev` — never by the serverless handler, which imports the
 * module above for the routes alone.
 */
/**
 * Local production entry point: serve the built `dist/` without Vite.
 *
 * Deliberately free of `vite`, so `npm run build && npm start` works with
 * only the runtime dependencies installed.
 */
export async function startServer() {
  await createApp();
}
