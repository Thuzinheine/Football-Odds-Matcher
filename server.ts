import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import { GoogleGenAI, Type } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env first, then .env.local (overriding if present)
dotenv.config({ path: path.resolve(__dirname, ".env") });
const envLocalPath = path.resolve(__dirname, ".env.local");
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: true });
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
  ai: GoogleGenAI,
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
  ai: GoogleGenAI,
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
          "time",
          "homeTeam",
          "awayTeam",
          "handicap",
          "goalLine",
          "goalDown",
          "awayOdds",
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

async function startServer() {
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
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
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
      const apiError = toApiError(err);
      return res.status(apiError.status).json({ error: apiError.message });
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
- awayHasArrow: true when the AWAY team (right-hand team cell) carries the "↑", otherwise false. Only one of the two teams per row carries an arrow.
- prevHandicap / prevAwayOdds / prevGoalLine / prevGoalDown: ONLY for updated sheets.

THE COLUMN ORDER IS FIXED — read the sheet strictly left to right:
  G ↑ | Body | team | time | team | Body | G ↓
The "↑" is printed immediately BEFORE one of the two team names, and the arrow MOVES FROM ROW TO ROW: some rows carry it on the left team, others on the right team. One row through the sheet therefore looks like this:

  3 -50 | 1 -70 | ↑အယ်ခမာ   | 12:15 | စတမ်းဂရုပ် | 1 +50 | 3 +30      ← arrow LEFT
  3 +60 | = -60 | ↑မာဆေး    | 12:15 | ဆယ်တာဘိဂို | = +40 | 3 -80      ← arrow LEFT
  3 -10 | 1 -50 | ဘီလီစတုန်း | 12:15 | ပွဲလှ      | ↑1 +30 | 3 -10      ← arrow RIGHT
          2 -60 |           | 12:15 | ↑ဂျူဗင်တပ်  | 2 +40 |            ← arrow RIGHT (bodies swapped)

Rules:
  - The team carrying "↑" is on the side where the FILLED-IN Body sits. The other team's Body cell is blank.
  - "↑" on the LEFT team → goalLine (G ↑) = far-left, handicap (Body 1) = left Body, awayOdds (Body 2) = right Body, goalDown (G ↓) = far-right, and awayHasArrow = false.
  - "↑" on the RIGHT team → goalDown (G ↓) = far-RIGHT, awayOdds (Body 2) = right Body, handicap (Body 1) = left Body, goalLine (G ↑) = far-left, and awayHasArrow = true.
  - Never assume the arrow is always on one side: check every row individually.
  - The far-left G ↑ and the far-right G ↓ are two different numbers. Never merge them, never leave goalDown empty when the sheet prints a value.

EVERY ROW MUST CONTAIN ALL OF THESE KEYS: time, homeTeam, awayTeam, handicap, goalLine, goalDown, awayOdds, awayHasArrow, prevHandicap, prevAwayOdds, prevGoalLine, prevGoalDown.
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
        goalLine="3 -50", handicap="1 -70", awayOdds="1 +50", goalDown="3 +30", awayHasArrow=false
    "3 +60 | = -60 | ↑မာဆေး | 12:15 | ဆယ်တာဘိဂို | = +40 | 3 -80"
      → goalLine="3 +60", handicap="= -60", awayOdds="= +40", goalDown="3 -80"
    "3 -10 | 1 -50 | ဘီလီစတုန်း | 12:15 | ပွဲလှ | ↑ 1 +30 | 3 -10"  (arrow on the RIGHT team)
      → arrow on ပွဲလှ, so: homeTeam="ဘီလီစတုန်း", awayTeam="ပွဲလှ",
        goalLine="3 -10", handicap="1 -50", awayOdds="1 +30", goalDown="3 -10", awayHasArrow=true
- Return ONLY valid JSON with key "scannedMatches".`;

      /**
       * Online betting sites lay a fixture out completely differently from the
       * printed Burmese sheet: no "↑" arrow, no left G column, and each fixture
       * takes TWO stacked lines. The printed-sheet prompt above does not apply.
       */
      const onlinePrompt = `You are an expert sports betting OCR parser. Parse EVERY fixture visible in this ONLINE betting-site screenshot.
The site lists each fixture as a PAIR of stacked lines inside a dark block:

  line 1 (teams):   [home team name]            [Body value]            [away team name]        [goal value?]
  line 2 (goals):   Over                        [Over/Under value]      Under

A real example:
  "လာဇီယို                     (blank)                       ရှီးအား                    = -65"
  "Over                        3 +10                         Under"

Field mapping — read the TEAMS line and the GOALS line separately:
- league: the tournament title printed on its own banded row (e.g. "Italy Serie A", "English Premier League").
  It applies to every fixture below it until the next league row appears. Dots/clock icons are decoration, ignore them.
- time: the clock only, exactly as printed after "ပွဲချိန် :" — e.g. "6:00 PM".
  DROP the date (13-12-2026) and the "ပွဲချိန် :" label; the table shows the
  clock alone, just like the printed sheet.
- homeTeam: the LEFT team name. awayTeam: the RIGHT team name.
- overOdds: the number in the middle of the GOALS line, on the "Over" row (e.g. "3 +10", "2 -25", "3 -55"). REQUIRED: "" only when blank.
- underOdds: this site prints the literal word "Under" with no number — always return "".

HOW THE SITE MARKS THE ပေါ်အသင်း (the team that carries the price):
- A Body value printed BETWEEN the two names belongs to the LEFT team.
    "အင်တာမီလန်        2 +65        တိုရီနို"     → အင်တာမီလန် is the ပေါ်အသင်း
- A "=" value printed AFTER the RIGHT name (far right, e.g. "= -65") means the
  RIGHT team is the ပေါ်အသင်း, and the number is its price.
    "ဆန်းဒါးလန်း                        နော်တင်ဟမ်ဖောက်     = -65"   → နော်တင်ဟမ်ဖောက် is the ပေါ်အသင်း, its price is "-65"
- The site quotes every price DIRECTLY — copy the digits exactly as printed. Never
  recompute, adjust or "repair" a number.

So fill these three fields from the ONE price the fixture shows:
- handicap (Body 1): the price WITHOUT the "=" sign, as printed ("2 +65", "1 -55", "-65", "-30").
- awayOdds (Body 2): ALWAYS "" — this site has no second Body price.
- awayHasArrow: true when the ပေါ်အသင်း is the RIGHT/away team (the "= ..." form),
  false when it is the LEFT/home team (the value printed between the names).

- goalLine / goalDown: ALWAYS "" — this site has no "G ↑" / "G ↓" columns. Any
  far-right "= ..." number is that team's price (see awayHasArrow above),
  never a goal value.
- prevHandicap / prevAwayOdds / prevGoalLine / prevGoalDown: always "" (online screenshots show only current prices).

EVERY ROW MUST CONTAIN ALL OF THESE KEYS: league, time, homeTeam, awayTeam, handicap, awayOdds, awayHasArrow,
goalLine, goalDown, overOdds, underOdds, prevHandicap, prevAwayOdds, prevGoalLine, prevGoalDown.

CRITICAL ACCURACY RULES:
- Never swap the left and right team names.
- Do not lose the league title or the "ပွဲချိန် :" time line.
- "Over" and "Under" are row labels, NOT team names — never put them in homeTeam/awayTeam.
- Preserve signs (+, -, =) and spacing exactly.
- Copy numbers verbatim: "3 +10" stays "3 +10". Never add, round or translate a price.
- Read every fixture in the screenshot; do not stop halfway.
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
      // Fill in every column so a field the model skipped still comes back as a
      // present-but-empty value instead of vanishing from the response, and drop
      // Over/Under figures a model may hallucinate for sheets that lack them.
      parsed.scannedMatches = parsed.scannedMatches.map((r: any) => ({
        league: r?.league ?? "",
        time: r?.time ?? "",
        homeTeam: r?.homeTeam ?? "",
        awayTeam: r?.awayTeam ?? "",
        handicap: r?.handicap ?? "",
        homeOdds: r?.homeOdds ?? "",
        awayOdds: r?.awayOdds ?? "",
        awayHasArrow: r?.awayHasArrow === true || r?.awayHasArrow === "true",
        goalLine: r?.goalLine ?? "",
        goalDown: r?.goalDown ?? "",
        // Online screenshots carry a real Over/Under row; printed sheets do not.
        overOdds: sheetType === "online" ? r?.overOdds ?? "" : "",
        underOdds: sheetType === "online" ? r?.underOdds ?? "" : "",
        prevHandicap: r?.prevHandicap ?? "",
        prevAwayOdds: r?.prevAwayOdds ?? "",
        prevGoalLine: r?.prevGoalLine ?? "",
        prevGoalDown: r?.prevGoalDown ?? "",
      }));
      const missingGoalDown = parsed.scannedMatches.filter((r: any) => !r.goalDown).length;
      if (missingGoalDown > 0) {
        console.warn(
          `[scan ${sheetType}/${mode}] ${missingGoalDown}/${parsed.scannedMatches.length} rows had no G ↓ value ` +
            `(model omitted it or the cell was blank)`
        );
      }
      const goalDownCount = parsed.scannedMatches.filter((r: any) => r.goalDown).length;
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

Myanmar Odds Reference Rules:
- "=" means 0 (level ball / သရေ). "= +50" means level ball with +50% win/loss payout; "= -50" means level ball giving -50% water.
- "1 -50" means giving 1 goal with -50% water (roughly equivalent to -0.5/-1 or -0.75 depending on water; "1 +50" is ~ -0.75/-1.0).
- Goal line "3 -20" means 3 goals with -20% water.
- Compare both Body (Handicap) AND Goal Line (G) + payout/water differences between Local and Online.
- Match team names even if one side is in Burmese (e.g. "အာဆင်နယ်") and the other is in English (e.g. "Arsenal").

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

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({ server: { middlewareMode: true } });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, "dist")));
    app.get("*", (_req, res) => {
      res.sendFile(path.resolve(__dirname, "dist", "index.html"));
    });
  }

  app.listen(Number(port), "0.0.0.0", () => {
    console.log(`Server running at http://localhost:${port}`);
  });
}

startServer();
