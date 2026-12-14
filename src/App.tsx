/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useLayoutEffect, useRef } from "react";
import {
  RefreshCw,
  ArrowRightLeft,
  FileText,
  Image as ImageIcon,
  Sparkles,
  ShieldAlert,
  TrendingUp,
  Trash2,
  ExternalLink,
  LayoutDashboard,
  ScanText,
  Scale,
  Settings as SettingsIcon,
  Globe,
  Moon,
  Sun,
  Key,
  ChevronRight,
  ChevronLeft,
  Trophy,
  Menu,
  X,
  History,
  CheckCheck,
  Eye,
  Pencil,
  Plus,
  Copy,
  Check,
  ZoomIn,
  Zap,
  Users,
  Search,
  List,
  LayoutGrid
} from "lucide-react";

interface OddsDetail {
  handicap: string;
  homeOdds: string;
  awayOdds: string;
  goalLine?: string;
  overOdds?: string;
  underOdds?: string;
}

interface ScannedMatch {
  league?: string;
  time: string;
  homeTeam: string;
  awayTeam: string;
  handicap: string;
  homeOdds: string;
  awayOdds: string;
  goalLine?: string;
  overOdds?: string;
  underOdds?: string;
  /**
   * Which side carries the "↑" (the ပေါ်အသင်း, i.e. the upper/favorite team).
   * `awayHasArrow: true` = Away (right), `awayHasArrow: false` = Home (left)
   * when `arrowPicked` is true.
   */
  homeHasArrow?: boolean;
  awayHasArrow?: boolean;
  /** True when either side carries the ↑ marker (scanned or user-picked). */
  arrowPicked?: boolean;
  /** The sheet's right-hand progress column (G ↓). */
  goalDown?: string;
  /**
   * Odds before the 5:30pm update. The source sheet strikes the old price
   * through and writes the new one in red, so the app keeps both.
   */
  prevHandicap?: string;
  prevHomeOdds?: string;
  prevAwayOdds?: string;
  prevGoalLine?: string;
  prevGoalDown?: string;
  prevOverOdds?: string;
  prevUnderOdds?: string;
}

interface MatchComparison {
  id: string;
  time: string;
  homeTeam: string;
  awayTeam: string;
  local: OddsDetail;
  online: OddsDetail;
  status: string;
  hasDiscrepancy: boolean;
  discrepancyNote: string;
}

interface ComparisonResult {
  summary: string;
  matches: MatchComparison[];
}

interface SavedHistoryItem {
  id: string;
  date: string;
  summary: string;
  count: number;
  result: ComparisonResult;
  localScanned: ScannedMatch[];
  onlineScanned: ScannedMatch[];
}

// Only used for the OpenRouter / OpenAI-compatible provider, never for the Gemini API.
const DEFAULT_OPENROUTER_MODEL = "google/gemini-3.8-flash";

function safeSetLocalStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn(`Failed to save "${key}" to localStorage:`, err);
  }
}

/**
 * Every sheet column becomes a defined string. Fields the model skipped would
 * otherwise be `undefined` and render as an empty cell with no "-" fallback.
 * Printed sheets have no Over/Under columns; online screenshots do, and their
 * values are kept so the comparison view can match on them.
 */
function normalizeRows(rows: any): ScannedMatch[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((r: any) => ({
    league: r?.league || "",
    time: r?.time || "",
    homeTeam: r?.homeTeam || "",
    awayTeam: r?.awayTeam || "",
    handicap: r?.handicap || "",
    homeOdds: r?.homeOdds || "",
    awayOdds: r?.awayOdds || "",
    homeHasArrow: isSet(r?.homeHasArrow),
    awayHasArrow: isSet(r?.awayHasArrow),
    arrowPicked: isSet(r?.arrowPicked) || isSet(r?.homeHasArrow) || isSet(r?.awayHasArrow),
    goalLine: r?.goalLine || "",
    goalDown: r?.goalDown || "",
    overOdds: r?.overOdds || "",
    underOdds: r?.underOdds || "",
    prevHandicap: r?.prevHandicap || "",
    prevAwayOdds: r?.prevAwayOdds || "",
    prevGoalLine: r?.prevGoalLine || "",
    prevGoalDown: r?.prevGoalDown || "",
  }));
}

/**
 * The columns hold strings, so a flag written as the boolean `true` becomes the
 * text "true" and survives every copy of the row. `""` / `undefined` / `false`
 * all mean "no".
 */
function isSet(v: unknown): boolean {
  return v === true || v === "true" || v === "1";
}

/**
 * The time column stays a plain clock like the printed sheet ("6:00 PM",
 * "12:15"), never the bulky `ပွဲချိန် : 13-12-2026 6:00 PM` line an online site
 * prints. Any date fragment is dropped and the clock is kept as-is.
 */
function localTimeOnly(raw?: string): string {
  const value = (raw || "").trim();
  if (!value) return "";
  // Strip a "ပွဲချိန် :" label, but never a clock such as "12:15".
  const withoutLabel = value.replace(/^[^:\d]*:\s*/, "").trim() || value;
  // Drop d-m-Y / Y-m-d date fragments; "12:15" is untouched (colons, not dashes).
  const dateLike = /\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/g;
  const clock = withoutLabel.replace(dateLike, " ").replace(/\s+/g, " ").trim();
  return clock || withoutLabel;
}

/**
 * One saved team name. The sheet and the betting site spell teams slightly
 * differently, so the user curates a canonical list once; later scans reuse it
 * instead of guessing.
 */
type TeamName = {
  /** The canonical spelling every future scan is corrected to. */
  name: string;
  /** Every spelling seen for this team (canonical one included). */
  aliases: string[];
};

/**
 * Team names belong to a league, because the same name can mean different
 * things across competitions. `league` is the league header exactly as it is
 * printed on the sheet ("Italy Serie A", "UEFA ယူရိုပါလိဂ်", …).
 */
type LeagueTeamNames = {
  league: string;
  teams: TeamName[];
};

const TEAM_NAMES_KEY = "odds_team_names_v2";
/** Remembers whether the Team Names page was last left in list or grid view. */
const TEAM_VIEW_KEY = "odds_team_view_mode";

/** Trim + collapse inner whitespace so "လာဇီယို  " matches "လာဇီယို". */
function normalizeTeamKey(raw?: string): string {
  return (raw || "").replace(/\s+/g, " ").trim();
}

/** Case-insensitive key: Latin team names may differ only in capitalisation. */
function teamKey(raw?: string): string {
  return normalizeTeamKey(raw).toLocaleLowerCase();
}

/** League headers are matched the same forgiving way as team names. */
function leagueKey(raw?: string): string {
  return teamKey(raw);
}

/**
 * Looks a scanned name up in the saved list. Only EXACT (whitespace/case
 * insensitive) matches are corrected — near matches are shown untouched so the
 * user decides, never the app.
 */
function resolveTeamName(raw: string, teams: TeamName[]): string {
  const key = teamKey(raw);
  if (!key) return raw;
  for (const team of teams) {
    if (teamKey(team.name) === key) return team.name;
    if (team.aliases.some((alias) => teamKey(alias) === key)) return team.name;
  }
  return raw;
}

/**
 * Resolves a team within its own league only. A name saved under another
 * league never leaks in, and a league with no list leaves the row as scanned.
 */
function resolveTeamNameInLeague(raw: string, league: string, groups: LeagueTeamNames[]): string {
  const group = groups.find((g) => leagueKey(g.league) === leagueKey(league));
  if (!group) return raw;
  return resolveTeamName(raw, group.teams);
}

/**
 * A tiny inline "add another spelling" box. Used inside a team row so the user
 * can teach the app that e.g. "ရိုးမား" and "ရှီးအား" are the same team.
 */
function AliasAdder(props: {
  isLight: boolean;
  language: "mm" | "en";
  onAdd: (alias: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");

  const commit = () => {
    const value = draft.trim();
    if (value) props.onAdd(value);
    setDraft("");
    setOpen(false);
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`text-xs px-2 py-0.5 rounded-full border transition ${
          props.isLight
            ? "border-slate-300 text-slate-500 hover:bg-slate-100"
            : "border-slate-700 text-slate-400 hover:bg-slate-800"
        }`}
      >
        {props.language === "mm" ? "+ မူကွဲ" : "+ alias"}
      </button>
    );
  }

  return (
    <input
      autoFocus
      type="text"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
        if (e.key === "Escape") {
          setDraft("");
          setOpen(false);
        }
      }}
      placeholder={props.language === "mm" ? "မူကွဲ စာလုံး" : "alias"}
      className={`text-xs px-2 py-0.5 rounded-full border focus:outline-none focus:ring-1 focus:ring-emerald-400 ${
        props.isLight
          ? "bg-white border-slate-300 text-slate-900"
          : "bg-slate-950 border-slate-600 text-slate-100"
      }`}
    />
  );
}

/**
 * Animates the List ⇄ Grid switch as a top-to-bottom wave.
 *
 * Each item is placed by its grid geometry rather than its index: rows
 * are formed from the page's own column count, so the wave always runs
 * row by row — first line, then the next, then the next — instead of
 * racing at a fixed 14ms beat that reads as a diagonal swarm. Within a
 * row, tiles fan out left to right over a shorter span, which is what
 * makes it feel like a wave rather than a staggered list.
 *
 * Serving both views from one pass means the old layout is never
 * animated out, so a tile can never be caught half-way between a 975px
 * row and a 322px tile, which is what made the earlier attempts look
 * like a scramble.
 *
 * Every tile starts from fully visible and moves forward into place. A
 * fade with a delay would leave the later tiles blank for a moment —
 * that was the blinking being reported.
 *
 * Call `capture()` right before the state change; items are matched by
 * their `data-flip` id.
 */
function useFlipLayout() {
  const pending = useRef(false);
  /** Colour of the travelling wave crest, so it reads as light on the dark theme. */
  const crest = useRef("rgba(16, 185, 129, 0.35)");

  /** Items in reading order: top row first, left to right within a row. */
  const ordered = (): HTMLElement[] => {
    const els = Array.from(document.querySelectorAll<HTMLElement>("[data-flip]"));
    return els
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .sort((a, b) => (Math.abs(a.r.top - b.r.top) < 8 ? a.r.left - b.r.left : a.r.top - b.r.top))
      .map((x) => x.el);
  };

  const capture = () => {
    pending.current = true;
  };

  useLayoutEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const els = ordered();
    if (els.length === 0) return;

    // Group into rows using the page's real columns, so a 3-column grid
    // gives 3 rows of 3 and a 1-column phone layout gives 9 rows of 1.
    const tops: number[] = [];
    els.forEach((el) => {
      const top = el.getBoundingClientRect().top;
      if (!tops.some((t) => Math.abs(t - top) < 8)) tops.push(top);
    });
    const perRow = Math.max(1, Math.round(els.length / Math.max(1, tops.length)));

    els.forEach((el, i) => {
      const row = Math.floor(i / perRow);
      const col = i % perRow;
      // 48ms between rows, 18ms across a row: the crest tilts slightly
      // instead of stepping. Close enough that the last row still lands
      // about a quarter-second after the first.
      const delay = row * 48 + col * 18;

      el.animate(
        [
          {
            opacity: 0.25,
            transform: "translateY(12px) scale(0.97)",
            filter: `drop-shadow(0 0 0 ${crest.current})`,
          },
          {
            opacity: 1,
            transform: "translateY(0) scale(1)",
            filter: `drop-shadow(0 0 16px ${crest.current})`,
            offset: 0.6,
          },
          {
            opacity: 1,
            transform: "translateY(0) scale(1)",
            filter: `drop-shadow(0 0 0 rgba(0, 0, 0, 0))`,
          },
        ],
        {
          duration: 380,
          delay,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          // `backwards` holds the first frame until the delay elapses,
          // which is what makes the crest visible travelling down the page.
          fill: "backwards",
        }
      );
    });
  });

  return capture;
}

/**
 * One saved team, drawn either as a full-width row (list) or as a tile
 * (grid). Both modes are the same editable data; only the layout differs,
 * so switching views never loses a half-typed rename.
 *
 * Every callback is keyed by the team's NAME, not its position, because the
 * list may be showing only the entries that matched a search.
 */
function TeamRow(props: {
  team: TeamName;
  index: number;
  league: string;
  isLight: boolean;
  language: "mm" | "en";
  view: "list" | "grid";
  showLeague: boolean;
  onRename: (oldName: string, nextName: string) => void;
  onAddAlias: (teamName: string, alias: string) => void;
  onRemoveAlias: (teamName: string, alias: string) => void;
  onDelete: (teamName: string) => void;
}) {
  const { team, index, isLight, language, view } = props;
  const grid = view === "grid";

  return (
    <div
      data-flip={`team:${props.league}:${team.name}`}
      className={`flip-item rounded-xl border ${
        grid ? "flex flex-col gap-2 p-3" : "flex flex-wrap items-center gap-2 px-3 py-2"
      } ${isLight ? "border-slate-200 bg-slate-50" : "border-slate-800 bg-slate-950/60"}`}
    >
      <div className={`flex items-center gap-1.5 min-w-0 ${grid ? "" : "flex-1"}`}>
        <span
          className={`shrink-0 text-right text-xs font-mono ${
            grid ? "w-5" : "w-6"
          } ${isLight ? "text-slate-400" : "text-slate-500"}`}
        >
          {index + 1}
        </span>
        <input
          type="text"
          key={`${props.league}-${team.name}`}
          defaultValue={team.name}
          title={language === "mm" ? "နာမည် ပြင်ရန်" : "Rename"}
          onBlur={(e) => props.onRename(team.name, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          className={`min-w-0 flex-1 bg-transparent text-sm font-medium rounded px-2 py-1 border focus:outline-none focus:ring-1 focus:ring-emerald-400 ${
            isLight ? "border-transparent text-slate-900" : "border-transparent text-slate-100"
          }`}
        />
        {/* In grid mode the league name rides under each tile, so a search
            that spans leagues still says where a team belongs. */}
        {grid && props.showLeague && (
          <span className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded ${isLight ? "bg-slate-200 text-slate-600" : "bg-slate-800 text-slate-400"}`}>
            {props.league}
          </span>
        )}
      </div>

      {/* Aliases, the "+ alias" button and Delete share one row. Delete used
          to sit on its own line in grid mode, which left a dead band of
          space under every tile; keeping it here closes that gap and puts
          every action for a team on one line. */}
      <div className={`flex flex-wrap items-center gap-1 ${grid ? "mt-auto w-full" : "w-full"}`}>
        {team.aliases.map((alias) => (
          <span
            key={alias}
            className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full ${
              isLight ? "bg-amber-100 text-amber-800" : "bg-amber-500/15 text-amber-400"
            }`}
          >
            {alias}
            <button
              type="button"
              onClick={() => props.onRemoveAlias(team.name, alias)}
              title={language === "mm" ? "မူကွဲ ဖျက်ရန်" : "Remove alias"}
              className="opacity-60 hover:opacity-100"
            >
              ×
            </button>
          </span>
        ))}
        <AliasAdder
          isLight={isLight}
          language={language}
          onAdd={(alias) => props.onAddAlias(team.name, alias)}
        />
        {/* ml-auto pins Delete to the right edge of the row, so it lines up
            at the same height as "+ alias" instead of dropping below it. */}
        <button
          type="button"
          onClick={() => props.onDelete(team.name)}
          title={language === "mm" ? "ဖျက်ရန်" : "Delete"}
          className={`shrink-0 ml-auto p-1.5 rounded-lg transition ${
            isLight
              ? "text-slate-400 hover:text-red-500 hover:bg-red-50"
              : "text-slate-500 hover:text-red-400 hover:bg-red-500/10"
          }`}
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<
    "dashboard" | "scan" | "compare" | "history" | "teamNames" | "settings"
  >("dashboard");
  const [scanSubTab, setScanSubTab] = useState<"local" | "online">("local");
  const [isEditMode, setIsEditMode] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showReferenceImage, setShowReferenceImage] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);

  // Settings state (saved). Each provider keeps its own key so switching
  // between Gemini and OpenRouter never overwrites the other key.
  const [apiProvider, setApiProvider] = useState<"gemini" | "openrouter">("gemini");
  const [geminiApiKey, setGeminiApiKey] = useState("");
  const [openRouterApiKey, setOpenRouterApiKey] = useState("");
  const [openRouterEndpoint, setOpenRouterEndpoint] = useState("https://openrouter.ai/api/v1/chat/completions");
  const [openRouterModel, setOpenRouterModel] = useState(DEFAULT_OPENROUTER_MODEL);
  const [language, setLanguage] = useState<"mm" | "en">("mm");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  // Scan speed preset: "fast" leads with the lite models, "balanced" is the
  // default mix, "accurate" spends thinking tokens on hard-to-read photos.
  const [scanMode, setScanMode] = useState<"fast" | "balanced" | "accurate">("balanced");

  // Settings draft state (for OK / Cancel editing in Settings tab)
  const [draftApiProvider, setDraftApiProvider] = useState<"gemini" | "openrouter">("gemini");
  const [draftGeminiApiKey, setDraftGeminiApiKey] = useState("");
  const [draftOpenRouterApiKey, setDraftOpenRouterApiKey] = useState("");
  const [draftOpenRouterEndpoint, setDraftOpenRouterEndpoint] = useState("https://openrouter.ai/api/v1/chat/completions");
  const [draftOpenRouterModel, setDraftOpenRouterModel] = useState(DEFAULT_OPENROUTER_MODEL);
  const [showApiKey, setShowApiKey] = useState(false);
  const [settingsSavedMsg, setSettingsSavedMsg] = useState<string | null>(null);
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const customApiKey = apiProvider === "openrouter" ? openRouterApiKey : geminiApiKey;
  const draftApiKey = draftApiProvider === "openrouter" ? draftOpenRouterApiKey : draftGeminiApiKey;
  const setDraftApiKey = (value: string) => {
    if (draftApiProvider === "openrouter") {
      setDraftOpenRouterApiKey(value);
    } else {
      setDraftGeminiApiKey(value);
    }
  };

  // Input state (images kept in memory only so localStorage never overflows)
  const [localImage, setLocalImage] = useState<string | null>(null);
  const [onlineImage, setOnlineImage] = useState<string | null>(null);
  const [localText, setLocalText] = useState("");
  const [onlineText, setOnlineText] = useState("");

  // Editable Scanned Data State
  const [localScanned, setLocalScanned] = useState<ScannedMatch[]>([]);
  const [onlineScanned, setOnlineScanned] = useState<ScannedMatch[]>([]);

  const [loadingLocal, setLoadingLocal] = useState(false);
  const [loadingOnline, setLoadingOnline] = useState(false);
  const [loadingBoth, setLoadingBoth] = useState(false);
  const [compareLoading, setCompareLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ComparisonResult | null>(null);
  const [comparisonFilter, setComparisonFilter] = useState<"all" | "discrepancy" | "matched">("all");
  const [history, setHistory] = useState<SavedHistoryItem[]>([]);
  /** Curated team spellings, grouped per league. Reused by every scan. */
  const [leagueTeams, setLeagueTeams] = useState<LeagueTeamNames[]>([]);
  const [teamNameDraft, setTeamNameDraft] = useState("");
  /** Which league section is open; "" = collapsed list of leagues. */
  const [activeTeamLeague, setActiveTeamLeague] = useState<string>("");
  /** How the team list is drawn: a single column of rows, or a tile grid.
   *  Restored from the last session, so a refresh does not undo the choice. */
  const [teamViewMode, setTeamViewMode] = useState<"list" | "grid">(() => {
    try {
      const saved = localStorage.getItem(TEAM_VIEW_KEY);
      return saved === "grid" ? "grid" : "list";
    } catch {
      return "list";
    }
  });
  /** Glides rows between their list and grid positions on the view switch. */
  const captureFlip = useFlipLayout();

  /** Switches and remembers the view, so a refresh reopens the same way. */
  const changeTeamView = (mode: "list" | "grid") => {
    setTeamViewMode(mode);
    try {
      localStorage.setItem(TEAM_VIEW_KEY, mode);
    } catch {}
  };
  /** Free-text filter across every league, so a name can be found without
   *  opening each league in turn once the list grows past a few hundred. */
  const [teamSearch, setTeamSearch] = useState("");
  /** Leagues collapsed in grid mode; open by default so nothing is hidden. */
  const [collapsedLeagues, setCollapsedLeagues] = useState<Record<string, boolean>>({});
  const [localProgress, setLocalProgress] = useState(0);
  const [onlineProgress, setOnlineProgress] = useState(0);
  const [bothProgress, setBothProgress] = useState(0);
  // Real elapsed time so a long scan looks like progress, not a hang.
  const [scanElapsed, setScanElapsed] = useState(0);
  const anyScanRunning = loadingLocal || loadingOnline || loadingBoth || compareLoading;

  useEffect(() => {
    if (!anyScanRunning) {
      setScanElapsed(0);
      return;
    }
    const startedAt = Date.now();
    setScanElapsed(0);
    const interval = setInterval(() => setScanElapsed(Math.floor((Date.now() - startedAt) / 1000)), 500);
    return () => clearInterval(interval);
  }, [anyScanRunning]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (loadingLocal) {
      setLocalProgress(15);
      interval = setInterval(() => {
        setLocalProgress((prev) => (prev >= 95 ? 95 : prev + 12));
      }, 200);
    } else {
      setLocalProgress(100);
      const timer = setTimeout(() => setLocalProgress(0), 300);
      return () => clearTimeout(timer);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [loadingLocal]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (loadingOnline) {
      setOnlineProgress(15);
      interval = setInterval(() => {
        setOnlineProgress((prev) => (prev >= 95 ? 95 : prev + 12));
      }, 200);
    } else {
      setOnlineProgress(100);
      const timer = setTimeout(() => setOnlineProgress(0), 300);
      return () => clearTimeout(timer);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [loadingOnline]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (loadingBoth) {
      setBothProgress(15);
      interval = setInterval(() => {
        setBothProgress((prev) => (prev >= 95 ? 95 : prev + 10));
      }, 250);
    } else {
      setBothProgress(100);
      const timer = setTimeout(() => setBothProgress(0), 300);
      return () => clearTimeout(timer);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [loadingBoth]);

  useEffect(() => {
    // Clean up legacy oversized base64 image keys if present
    localStorage.removeItem("odds_local_image");
    localStorage.removeItem("odds_online_image");

    const savedSettings = localStorage.getItem("odds_app_settings");
    if (savedSettings) {
      try {
        const parsed = JSON.parse(savedSettings);
        // Migrate the old single-key format to the per-provider keys.
        const legacyKey = typeof parsed.customApiKey === "string" ? parsed.customApiKey : "";
        const savedGeminiKey = typeof parsed.geminiApiKey === "string" ? parsed.geminiApiKey : legacyKey;
        const savedOpenRouterKey =
          typeof parsed.openRouterApiKey === "string" ? parsed.openRouterApiKey : legacyKey;

        if (parsed.apiProvider) {
          setApiProvider(parsed.apiProvider);
          setDraftApiProvider(parsed.apiProvider);
        }
        setGeminiApiKey(savedGeminiKey);
        setDraftGeminiApiKey(savedGeminiKey);
        setOpenRouterApiKey(savedOpenRouterKey);
        setDraftOpenRouterApiKey(savedOpenRouterKey);
        if (parsed.openRouterEndpoint) {
          setOpenRouterEndpoint(parsed.openRouterEndpoint);
          setDraftOpenRouterEndpoint(parsed.openRouterEndpoint);
        }
        if (parsed.openRouterModel) {
          setOpenRouterModel(parsed.openRouterModel);
          setDraftOpenRouterModel(parsed.openRouterModel);
        }
        if (parsed.language) setLanguage(parsed.language);
        if (parsed.theme) setTheme(parsed.theme);
        if (parsed.scanMode) setScanMode(parsed.scanMode);
      } catch (e) {
        console.error(e);
      }
    }

    const savedHistory = localStorage.getItem("odds_saved_history_tables_v3");
    if (savedHistory) {
      try {
        setHistory(JSON.parse(savedHistory));
      } catch (e) {
        console.error(e);
      }
    }

    const savedTeamNames = localStorage.getItem(TEAM_NAMES_KEY);
    if (savedTeamNames) {
      try {
        const parsed = JSON.parse(savedTeamNames);
        if (Array.isArray(parsed)) {
          setLeagueTeams(
            parsed
              .filter((g: any) => g && typeof g.league === "string")
              .map((g: any) => ({
                league: normalizeTeamKey(g.league),
                teams: Array.isArray(g.teams)
                  ? g.teams
                      .filter((t: any) => t && typeof t.name === "string" && t.name.trim())
                      .map((t: any) => ({
                        name: normalizeTeamKey(t.name),
                        aliases: Array.isArray(t.aliases)
                          ? t.aliases.map((a: any) => normalizeTeamKey(String(a))).filter(Boolean)
                          : [],
                      }))
                  : [],
              }))
          );
        }
      } catch (e) {
        console.error(e);
      }
    }

    const savedLocalScanned = localStorage.getItem("odds_local_scanned");
    if (savedLocalScanned) {
      try {
        setLocalScanned(normalizeRows(JSON.parse(savedLocalScanned)));
      } catch {}
    }
    const savedOnlineScanned = localStorage.getItem("odds_online_scanned");
    if (savedOnlineScanned) {
      try {
        setOnlineScanned(normalizeRows(JSON.parse(savedOnlineScanned)));
      } catch {}
    }
    const savedLocalText = localStorage.getItem("odds_local_text");
    if (savedLocalText) setLocalText(savedLocalText);
    const savedOnlineText = localStorage.getItem("odds_online_text");
    if (savedOnlineText) setOnlineText(savedOnlineText);
  }, []);

  const saveSettings = (
    newSettings: Partial<{
      apiProvider: "gemini" | "openrouter";
      geminiApiKey: string;
      openRouterApiKey: string;
      openRouterEndpoint: string;
      openRouterModel: string;
      language: "mm" | "en";
      theme: "dark" | "light";
      scanMode: "fast" | "balanced" | "accurate";
    }>
  ) => {
    const updated = {
      apiProvider,
      geminiApiKey,
      openRouterApiKey,
      openRouterEndpoint,
      openRouterModel,
      language,
      theme,
      scanMode,
      ...newSettings,
    };
    if (newSettings.apiProvider !== undefined) setApiProvider(newSettings.apiProvider);
    if (newSettings.geminiApiKey !== undefined) setGeminiApiKey(newSettings.geminiApiKey);
    if (newSettings.openRouterApiKey !== undefined) setOpenRouterApiKey(newSettings.openRouterApiKey);
    if (newSettings.openRouterEndpoint !== undefined) setOpenRouterEndpoint(newSettings.openRouterEndpoint);
    if (newSettings.openRouterModel !== undefined) setOpenRouterModel(newSettings.openRouterModel);
    if (newSettings.language !== undefined) setLanguage(newSettings.language);
    if (newSettings.theme !== undefined) setTheme(newSettings.theme);
    if (newSettings.scanMode !== undefined) setScanMode(newSettings.scanMode);

    safeSetLocalStorage("odds_app_settings", JSON.stringify(updated));
  };

  const hasUnsavedApiChanges =
    draftApiProvider !== apiProvider ||
    draftGeminiApiKey !== geminiApiKey ||
    draftOpenRouterApiKey !== openRouterApiKey ||
    (draftApiProvider === "openrouter" &&
      (draftOpenRouterEndpoint !== openRouterEndpoint || draftOpenRouterModel !== openRouterModel));

  const handleSaveApiSettings = () => {
    const cleanedEndpoint =
      draftOpenRouterEndpoint.trim() || "https://openrouter.ai/api/v1/chat/completions";
    const cleanedModel = draftOpenRouterModel.trim() || DEFAULT_OPENROUTER_MODEL;
    setDraftOpenRouterEndpoint(cleanedEndpoint);
    setDraftOpenRouterModel(cleanedModel);
    saveSettings({
      apiProvider: draftApiProvider,
      geminiApiKey: draftGeminiApiKey.trim(),
      openRouterApiKey: draftOpenRouterApiKey.trim(),
      openRouterEndpoint: cleanedEndpoint,
      openRouterModel: cleanedModel,
    });
    setDraftGeminiApiKey(draftGeminiApiKey.trim());
    setDraftOpenRouterApiKey(draftOpenRouterApiKey.trim());
    setSettingsSavedMsg(
      language === "mm" ? "API ဆက်တင်ကို သိမ်းဆည်းပြီးပါပြီ။" : "API settings saved."
    );
    setTimeout(() => setSettingsSavedMsg(null), 2500);
  };

  const handleCancelApiSettings = () => {
    setDraftApiProvider(apiProvider);
    setDraftGeminiApiKey(geminiApiKey);
    setDraftOpenRouterApiKey(openRouterApiKey);
    setDraftOpenRouterEndpoint(openRouterEndpoint);
    setDraftOpenRouterModel(openRouterModel);
    setTestResult(null);
    setSettingsSavedMsg(
      language === "mm" ? "ပြင်ဆင်မှုကို ပယ်ဖျက်ပြီး မူလအတိုင်း ပြန်ထားပါပြီ။" : "Changes reverted."
    );
    setTimeout(() => setSettingsSavedMsg(null), 2000);
  };

  const handleTestConnection = async () => {
    setTestLoading(true);
    setTestResult(null);
    try {
      const response = await fetch("/api/test-connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiProvider: draftApiProvider,
          customApiKey: draftApiKey.trim(),
          openRouterEndpoint: draftOpenRouterEndpoint,
          openRouterModel: draftOpenRouterModel,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Connection test failed.");
      setTestResult({ ok: true, message: data.message || "Connection successful." });
    } catch (err: any) {
      setTestResult({ ok: false, message: err.message || "Connection test failed." });
    } finally {
      setTestLoading(false);
    }
  };

  const t = (key: string) => {
    const dict: { [k: string]: { mm: string; en: string } } = {
      appName: { mm: "ဘော်လုံးပွဲ ကြေးတိုက်စစ်", en: "Football Odds Matcher" },
      appSub: { mm: "သပ်ရပ်သော ကြေးစာရွက် ဇယားစနစ်", en: "Clean Odds Sheet System" },
      dash: { mm: "ပင်မ", en: "Dashboard" },
      scan: { mm: "စကန်ရလဒ်", en: "Scan Result" },
      compare: { mm: "တိုက်စစ်ဇယား", en: "Comparison" },
      history: { mm: "မှတ်တမ်း", en: "History" },
      settings: { mm: "ဆက်တင်", en: "Settings" },

      localTitle: { mm: "၁။ Local ကြေးစာရွက် (Baseline)", en: "1. Local Odds Sheet (Baseline)" },
      localSub: { mm: "အဓိက အတည်ပြုမည့် မူရင်းကြေးစာရွက်", en: "Primary reference baseline sheet" },
      localUploadPrompt: { mm: "Local ပုံ သို့မဟုတ် Screenshot တင်ရန် (Click သို့မဟုတ် Ctrl+V)", en: "Upload Local image or paste (Ctrl+V)" },
      localTextPlaceholder: { mm: "သို့မဟုတ် Local ကြေးစာသား/မှတ်စုများ ရိုက်ထည့်ပါ...", en: "Or type local odds notes..." },
      scanLocalBtn: { mm: "Local ကြေး သီးသန့် Scan ဖတ်မည်", en: "Scan Local Sheet Only" },

      onlineTitle: { mm: "၂။ Online Website ကြေးစာရွက်", en: "2. Online Website Odds Sheet" },
      onlineSub: { mm: "တိုက်စစ်မည့် အင်တာနက်ဝဘ်ဆိုက် SS", en: "Website screenshot to compare" },
      onlineUploadPrompt: { mm: "Online Website SS တင်ရန် (Click သို့မဟုတ် Ctrl+V)", en: "Upload Online SS or paste (Ctrl+V)" },
      onlineTextPlaceholder: { mm: "သို့မဟုတ် Online ကြေးစာသား/မှတ်စုများ ရိုက်ထည့်ပါ...", en: "Or type online odds notes..." },
      scanOnlineBtn: { mm: "Online ကြေး သီးသန့် Scan ဖတ်မည်", en: "Scan Online Sheet Only" },

      scanBothBtn: { mm: "စာရွက်နှစ်ခုလုံး ပူးတွဲ Scan ဖတ်မည် (Scan Both)", en: "Scan Both Sheets Simultaneously" },

      editMode: { mm: "Edit Mode (ပြင်ရန်)", en: "Edit Mode" },
      viewMode: { mm: "View Mode (ကြည့်ရန်)", en: "View Mode" },
      compareVerifiedBtn: { mm: "ဤစစ်ဆေးပြီးသား ဒေတာများကို တိုက်စစ်မည်", en: "Compare Verified Data" },
      backToScan: { mm: "Scan ဇယားသို့ ပြန်သွားရန်", en: "Back to Scan" },
      clearHistory: { mm: "မှတ်တမ်းအားလုံး ဖျက်မည်", en: "Clear All History" },
      noHistory: { mm: "သိမ်းဆည်းထားသော မှတ်တမ်း မရှိသေးပါ။", en: "No saved history records." },
      viewTable: { mm: "ဇယားကြည့်ရန်", en: "View Table" },

      apiProviderLabel: { mm: "AI API Provider ရွေးချယ်ရန်", en: "Select AI API Provider" },
      customApiKeyLabel: { mm: "Custom API Key ထည့်သွင်းရန်", en: "Custom API Key" },
      languageLabel: { mm: "ဘာသာစကား (Language)", en: "Language" },
      themeLabel: { mm: "အရောင်အသွေး (Theme Mode)", en: "Theme Mode" },
      scanModeLabel: { mm: "Scan မြန်နှုန်း (Scan Speed)", en: "Scan Speed" },
      scanModeFast: { mm: "မြန်ဆန်စွာ", en: "Fast" },
      scanModeBalanced: { mm: "မျှတစွာ", en: "Balanced" },
      scanModeAccurate: { mm: "တိကျစွာ", en: "Accurate" },
      scanModeHelp: {
        mm: "မြန်ဆန်စွာ = မော်ဒယ်သေးဖြင့် ဖတ်သည် (အမြန်ဆုံး၊ စာလုံးသေးလျှင် မှားနိုင်)။ မျှတစွာ = ပုံမှန် (အကြံပြုထားသည်)။ တိကျစွာ = ပိုစဉ်းစားစေသည် (နှေးသည်၊ ပုံမှုန်လျှင် သင့်တော်သည်)။",
        en: "Fast = lite model, quickest (may misread tiny text). Balanced = recommended default. Accurate = more reasoning, slower, best for blurry photos.",
      },
      baselineSave: { mm: "မူလကြေး သိမ်းမည်", en: "Save Baseline" },
      baselineSaved: {
        mm: "မူလကြေးအဖြစ် သိမ်းဆည်းပြီးပါပြီ။ ယခု ပြန်စကန်ပါ။",
        en: "Current prices saved as baseline. Now re-scan.",
      },
      baselineHelp: {
        mm: "ပြန်စကန်မည့်အဆင့်တွင် ဤခလုတ်ကို နှိပ်ပြီးမှ ပြန်စကန်ပါ။ ကြေးပြောင်းသွားလျှင် မူလကြေးကို ခြစ်ပြပြီး အသစ်ကို အနီဖြင့် ပြပါမည်။",
        en: "Press before re-scanning. Changed prices then show the old price struck through and the new one in red.",
      },
      clearChanges: { mm: "အပြောင်းအလဲ ရှင်းမည်", en: "Clear Changes" },
      changedRows: { mm: "ကြေးပြောင်းသည့် ပွဲစဉ်", en: "changed fixtures" },
      noChange: { mm: "မပြောင်းလဲပါ", en: "No changes" },
    };

    return dict[key] ? dict[key][language] || dict[key].en : key;
  };

  // Phone screenshots are often 3000px+ wide and several MB. Sending them raw
  // costs upload time and Gemini tiles them into thousands of image tokens.
  // Odds sheets are dense: the narrow "G ↓" column and the tiny team names get
  // unreadable below ~3000px, so keep more resolution than a plain photo needs.
  const MAX_SCAN_IMAGE_SIDE = 3072;

  const optimizeScanImage = (file: File): Promise<string> =>
    new Promise((resolve) => {
      const fallbackToOriginal = () => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.readAsDataURL(file);
      };

      if (!file.type.startsWith("image/")) {
        fallbackToOriginal();
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const longestSide = Math.max(img.naturalWidth, img.naturalHeight);
        const needsResize = longestSide > MAX_SCAN_IMAGE_SIDE;
        const needsReencode = needsResize || file.size > 1_500_000;
        if (!needsReencode) {
          URL.revokeObjectURL(objectUrl);
          fallbackToOriginal();
          return;
        }
        const scale = needsResize ? MAX_SCAN_IMAGE_SIDE / longestSide : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          fallbackToOriginal();
          return;
        }
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(objectUrl);
        try {
          resolve(canvas.toDataURL("image/jpeg", 0.95));
        } catch {
          fallbackToOriginal();
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        fallbackToOriginal();
      };
      img.src = objectUrl;
    });

  const applyScanImage = async (file: File, type: "local" | "online") => {
    const dataUrl = await optimizeScanImage(file);
    if (type === "local") {
      setLocalImage(dataUrl);
    } else {
      setOnlineImage(dataUrl);
    }
  };

  const readFileAsDataUrl = (file: File, type: "local" | "online") => {
    void applyScanImage(file, type);
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>, type: "local" | "online") => {
    const file = e.target.files?.[0];
    if (!file) return;
    readFileAsDataUrl(file, type);
    e.target.value = "";
  };

  const handleImagePaste = (e: React.ClipboardEvent, type: "local" | "online") => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith("image/")) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          readFileAsDataUrl(file, type);
          break;
        }
      }
    }
  };

  const executeScan = async (image: string | null, text: string, type: "local" | "online") => {
    const response = await fetch("/api/scan-sheet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image,
        text,
        type,
        customApiKey,
        apiProvider,
        openRouterEndpoint,
        openRouterModel,
        scanMode,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Failed to scan ${type} sheet`);
    if (data.scanDebug) {
      console.info(`[scan ${type}] rows=${data.scanDebug.rows} G↑=${data.scanDebug.goalUpFilled} G↓=${data.scanDebug.goalDownFilled}`);
      if (type === "local" && data.scanDebug.rows > 0 && data.scanDebug.goalDownFilled === 0) {
        console.warn(`[scan ${type}] the model returned no G ↓ values at all — check the sheet or retry the scan.`);
      }
    }
    // Every scan runs through the saved team names, so a spelling the user has
    // already corrected is never re-introduced by the model.
    return applySavedTeamNames(normalizeRows(data.scannedMatches));
  };

  const handleScanLocal = async () => {
    if (!localImage && !localText.trim()) {
      setError(
        language === "mm"
          ? "ကျေးဇူးပြု၍ Local ကြေးစာရွက် (ပုံ သို့မဟုတ် စာသား) ထည့်သွင်းပါ။"
          : "Please provide Local odds sheet."
      );
      return;
    }
    setLoadingLocal(true);
    setError(null);
    try {
      const matches = await executeScan(localImage, localText, "local");
      setLocalScanned(matches);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(matches));
      if (localText) safeSetLocalStorage("odds_local_text", localText);
      setScanSubTab("local");
      setActiveTab("scan");
    } catch (err: any) {
      setError(err.message || "Local Scan error");
    } finally {
      setLoadingLocal(false);
    }
  };

  const handleScanOnline = async () => {
    if (!onlineImage && !onlineText.trim()) {
      setError(
        language === "mm"
          ? "ကျေးဇူးပြု၍ Online ကြေးစာရွက် (ပုံ သို့မဟုတ် စာသား) ထည့်သွင်းပါ။"
          : "Please provide Online odds sheet."
      );
      return;
    }
    setLoadingOnline(true);
    setError(null);
    try {
      const matches = await executeScan(onlineImage, onlineText, "online");
      setOnlineScanned(matches);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(matches));
      if (onlineText) safeSetLocalStorage("odds_online_text", onlineText);
      setScanSubTab("online");
      setActiveTab("scan");
    } catch (err: any) {
      setError(err.message || "Online Scan error");
    } finally {
      setLoadingOnline(false);
    }
  };

  const handleScanBoth = async () => {
    if ((!localImage && !localText.trim()) || (!onlineImage && !onlineText.trim())) {
      setError(
        language === "mm"
          ? "Scan Both အတွက် Local နှင့် Online စာရွက်နှစ်ခုလုံး ပူးတွဲတင်ပေးရန် လိုအပ်ပါသည်။"
          : "Scan Both requires both Local and Online sheets."
      );
      return;
    }
    setLoadingBoth(true);
    setError(null);
    try {
      const [localMatches, onlineMatches] = await Promise.all([
        executeScan(localImage, localText, "local"),
        executeScan(onlineImage, onlineText, "online"),
      ]);

      setLocalScanned(localMatches);
      setOnlineScanned(onlineMatches);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(localMatches));
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(onlineMatches));
      if (localText) safeSetLocalStorage("odds_local_text", localText);
      if (onlineText) safeSetLocalStorage("odds_online_text", onlineText);

      setScanSubTab("local");
      setActiveTab("scan");
    } catch (err: any) {
      setError(err.message || "Scan Both error");
    } finally {
      setLoadingBoth(false);
    }
  };

  const handleCompareScanned = async () => {
    if (localScanned.length === 0) {
      setError(
        language === "mm"
          ? "Local Scan ဒေတာ မရှိသေးပါ။ Local ကို အရင် Scan ဖတ်ပါ။"
          : "Please scan Local baseline first."
      );
      return;
    }
    if (onlineScanned.length === 0) {
      setError(
        language === "mm"
          ? "Online Scan ဒေတာ မရှိသေးပါ။ Online ကိုပါ Scan ဖတ်ပြီးမှ တိုက်စစ်ပါ။"
          : "Please scan Online website odds before comparing."
      );
      return;
    }
    setCompareLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/compare-scanned", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          localScanned,
          onlineScanned,
          customApiKey,
          apiProvider,
          openRouterEndpoint,
          openRouterModel,
          language,
        }),
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to compare");

      setResult(data);
      setActiveTab("compare");

      const newHistoryItem: SavedHistoryItem = {
        id: Date.now().toString(),
        date: new Date().toLocaleString(),
        summary: data.summary || "တိုက်စစ်ပြီးစီးပါပြီ",
        count: data.matches?.length || 0,
        result: data,
        localScanned: [...localScanned],
        onlineScanned: [...onlineScanned],
      };
      const updatedHistory = [newHistoryItem, ...history.slice(0, 19)];
      setHistory(updatedHistory);
      safeSetLocalStorage("odds_saved_history_tables_v3", JSON.stringify(updatedHistory));
    } catch (err: any) {
      setError(err.message || "Comparison error");
    } finally {
      setCompareLoading(false);
    }
  };

  const handleMatchFieldChange = (
    subTab: "local" | "online",
    index: number,
    field: keyof ScannedMatch,
    value: string
  ) => {
    if (subTab === "local") {
      const updated = [...localScanned];
      updated[index] = { ...updated[index], [field]: value };
      setLocalScanned(updated);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(updated));
    } else {
      const updated = [...onlineScanned];
      updated[index] = { ...updated[index], [field]: value };
      setOnlineScanned(updated);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(updated));
    }
  };

  /**
   * Toggles which team carries the "↑". Clicking the already-active side turns
   * the arrow off so the user has full manual control over Home / Away / None.
   */
  const handlePickArrow = (index: number, onAway: boolean) => {
    const apply = (list: ScannedMatch[]) =>
      list.map((row, i) => {
        if (i !== index) return row;
        const alreadyActive = isSet(row.arrowPicked) && Boolean(row.awayHasArrow) === onAway;
        if (alreadyActive) {
          return { ...row, homeHasArrow: false, awayHasArrow: false, arrowPicked: false };
        }
        return { ...row, homeHasArrow: !onAway, awayHasArrow: onAway, arrowPicked: true };
      });
    if (scanSubTab === "local") {
      const updated = apply(localScanned);
      setLocalScanned(updated);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(updated));
    } else {
      const updated = apply(onlineScanned);
      setOnlineScanned(updated);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(updated));
    }
  };

  /* ---------------------------------------------------------------- *
   * Team names, per league
   * ---------------------------------------------------------------- */

  /**
   * Applies a change on top of the CURRENT list. The inputs on the Team Name
   * page are uncontrolled (they commit on blur), so a handler must not replay a
   * `leagueTeams` array captured during some earlier render — that would drop
   * every edit made since.
   */
  const updateLeagueTeams = (change: (current: LeagueTeamNames[]) => LeagueTeamNames[]) => {
    setLeagueTeams((current) => {
      let next = change(current).filter((g) => g.teams.length > 0 || leagueKey(g.league) === leagueKey(activeTeamLeague));
      // Drop a league the moment its last team is removed and it is not open.
      next = next.filter((g) => g.teams.length > 0);
      next.sort((a, b) => a.league.localeCompare(b.league));
      safeSetLocalStorage(TEAM_NAMES_KEY, JSON.stringify(next));
      return next;
    });
  };

  /** Runs `change` on one league's teams, creating the group when needed. */
  const updateTeamsInLeague = (league: string, change: (current: TeamName[]) => TeamName[]) => {
    const key = leagueKey(league);
    updateLeagueTeams((current) => {
      const exists = current.some((g) => leagueKey(g.league) === key);
      if (!exists) return [...current, { league: normalizeTeamKey(league), teams: change([]) }];
      return current.map((g) => (leagueKey(g.league) === key ? { ...g, teams: change(g.teams) } : g));
    });
  };

  const activeTeams = (groups: LeagueTeamNames[] = leagueTeams): TeamName[] => {
    const group = groups.find((g) => leagueKey(g.league) === leagueKey(activeTeamLeague));
    return group ? group.teams : [];
  };

  /**
   * Case-insensitive search across team names AND their aliases, plus the
   * league name. Myanmar has no case, so a plain lowercase compare is enough.
   * `searchHits` is how many entries matched — the caller uses it to tell
   * "no leagues at all" apart from "nothing matched this search".
   */
  const teamSearchText = teamSearch.trim().toLowerCase();
  const filteredLeagueGroups = (() => {
    const open = leagueTeams.filter((g) => leagueKey(g.league) === leagueKey(activeTeamLeague));
    const pool = activeTeamLeague ? open : leagueTeams;
    if (!teamSearchText) return pool.map((g) => ({ league: g.league, teams: g.teams }));
    return pool
      .map((g) => ({
        league: g.league,
        teams: g.teams.filter(
          (team) =>
            team.name.toLowerCase().includes(teamSearchText) ||
            team.aliases.some((alias) => alias.toLowerCase().includes(teamSearchText))
        ),
      }))
      .filter((g) => g.teams.length > 0);
  })();
  const searchHitCount = filteredLeagueGroups.reduce((sum, g) => sum + g.teams.length, 0);

  /**
   * Rewrites scanned team names to their saved spelling, inside each row's own
   * league. Names that are not saved under that league are left exactly as
   * scanned — the user fixes them later and saves them from the Team Name page.
   */
  const applySavedTeamNames = (list: ScannedMatch[]): ScannedMatch[] => {
    if (!leagueTeams.length) return list;
    return list.map((row) => {
      if (!normalizeTeamKey(row.league) || !normalizeTeamKey(row.homeTeam || row.awayTeam)) return row;
      const homeTeam = resolveTeamNameInLeague(row.homeTeam, row.league, leagueTeams);
      const awayTeam = resolveTeamNameInLeague(row.awayTeam, row.league, leagueTeams);
      if (homeTeam === row.homeTeam && awayTeam === row.awayTeam) return row;
      return { ...row, homeTeam, awayTeam };
    });
  };

  const handleAddTeamName = () => {
    const name = normalizeTeamKey(teamNameDraft);
    if (!name || !activeTeamLeague) return;
    updateTeamsInLeague(activeTeamLeague, (current) =>
      current.some((t) => teamKey(t.name) === teamKey(name)) ? current : [...current, { name, aliases: [] }]
    );
    setTeamNameDraft("");
  };

  /* ── Name-keyed edit helpers ────────────────────────────────────────
   * The Team Name page can show a FILTERED slice of a league, so a row's
   * position in that slice says nothing about its position in the saved
   * list. These find the team by its current name instead, which stays
   * correct whether or not a search is narrowing the view. */

  /** Renames a team inside whichever league it lives in. */
  const renameTeamIn = (leagueName: string, oldName: string, nextName: string) => {
    const clean = normalizeTeamKey(nextName);
    if (!clean) return;
    updateTeamsInLeague(leagueName, (current) =>
      current.map((t) => (t.name === oldName && clean !== t.name ? { ...t, name: clean } : t))
    );
  };

  const addAliasIn = (leagueName: string, teamName: string, alias: string) => {
    const clean = normalizeTeamKey(alias);
    if (!clean) return;
    updateTeamsInLeague(leagueName, (current) =>
      current.map((t) => {
        if (t.name !== teamName) return t;
        if (t.aliases.some((a) => teamKey(a) === teamKey(clean))) return t;
        return { ...t, aliases: [...t.aliases, clean] };
      })
    );
  };

  const removeAliasIn = (leagueName: string, teamName: string, alias: string) => {
    updateTeamsInLeague(leagueName, (current) =>
      current.map((t) => (t.name === teamName ? { ...t, aliases: t.aliases.filter((a) => a !== alias) } : t))
    );
  };

  const deleteTeamIn = (leagueName: string, teamName: string) => {
    updateTeamsInLeague(leagueName, (current) => current.filter((t) => t.name !== teamName));
  };

  /** Merges the teams of two leagues together, e.g. two spellings of one league. */
  const handleMergeLeague = (from: string, into: string) => {
    const fromKey = leagueKey(from);
    const intoKey = leagueKey(into);
    if (!fromKey || !intoKey || fromKey === intoKey) return;
    updateLeagueTeams((current) => {
      const source = current.find((g) => leagueKey(g.league) === fromKey);
      if (!source) return current;
      const withoutSource = current.filter((g) => leagueKey(g.league) !== fromKey);
      if (!withoutSource.some((g) => leagueKey(g.league) === intoKey)) {
        return [...withoutSource, { league: normalizeTeamKey(into), teams: source.teams }];
      }
      return withoutSource.map((g) => {
        if (leagueKey(g.league) !== intoKey) return g;
        const teams = [...g.teams];
        source.teams.forEach((team) => {
          const key = teamKey(team.name);
          const existing = teams.find((t) => teamKey(t.name) === key);
          if (existing) {
            existing.aliases = [
              ...existing.aliases,
              ...team.aliases.filter((a) => !existing.aliases.some((e) => teamKey(e) === teamKey(a))),
              ...(team.name !== existing.name ? [team.name] : []),
            ];
            return;
          }
          teams.push(team);
        });
        return { ...g, teams };
      });
    });
    setActiveTeamLeague(normalizeTeamKey(into));
  };

  const handleDeleteLeague = (league: string) => {
    const key = leagueKey(league);
    updateLeagueTeams((current) => current.filter((g) => leagueKey(g.league) !== key));
    if (leagueKey(activeTeamLeague) === key) setActiveTeamLeague("");
  };

  /**
   * One-shot: pull every team of both tables into its own league section. A
   * league that has no section yet is created, so nothing is guessed.
   */
  const handleImportTeamNamesFromScans = () => {
    const wanted = new Map<string, { league: string; names: string[] }>();
    [...localScanned, ...onlineScanned].forEach((row) => {
      const league = normalizeTeamKey(row.league);
      if (!league) return;
      const key = leagueKey(league);
      if (!wanted.has(key)) wanted.set(key, { league, names: [] });
      const bucket = wanted.get(key)!;
      [row.homeTeam, row.awayTeam].forEach((raw) => {
        const name = normalizeTeamKey(raw);
        if (name && !bucket.names.some((n) => teamKey(n) === teamKey(name))) bucket.names.push(name);
      });
    });

    if (!wanted.size) {
      setToastMsg(language === "mm" ? "Scan ထဲတွင် အသင်းနာမည် မရှိပါ" : "No team names in the scans");
      setTimeout(() => setToastMsg(null), 2400);
      return;
    }

    let addedCount = 0;
    updateLeagueTeams((current) => {
      const next = current.map((g) => ({ ...g, teams: [...g.teams] }));
      wanted.forEach((bucket, key) => {
        let group = next.find((g) => leagueKey(g.league) === key);
        if (!group) {
          group = { league: bucket.league, teams: [] };
          next.push(group);
        }
        bucket.names.forEach((name) => {
          const nameKey = teamKey(name);
          if (group!.teams.some((t) => teamKey(t.name) === nameKey || t.aliases.some((a) => teamKey(a) === nameKey))) return;
          group!.teams.push({ name, aliases: [] });
          addedCount += 1;
        });
      });
      return next;
    });

    setToastMsg(
      addedCount
        ? language === "mm"
          ? `အသင်းနာမည် ${addedCount} ခု ထည့်ပြီးပါပြီ`
          : `Added ${addedCount} team names`
        : language === "mm"
        ? "ထပ်ထည့်စရာ အသင်းနာမည် မရှိပါ"
        : "Nothing new to add"
    );
    setTimeout(() => setToastMsg(null), 2400);
  };


  const handleAddMatchRow = (subTab: "local" | "online") => {
    const blankRow: ScannedMatch = {
      league: language === "mm" ? "အထွေထွေလိဂ် (General League)" : "General League",
      time: "",
      homeTeam: "",
      awayTeam: "",
      handicap: "",
      homeOdds: "",
      awayOdds: "",
      goalLine: "",
      overOdds: "",
      underOdds: "",
    };
    if (subTab === "local") {
      const updated = [...localScanned, blankRow];
      setLocalScanned(updated);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(updated));
    } else {
      const updated = [...onlineScanned, blankRow];
      setOnlineScanned(updated);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(updated));
    }
    setIsEditMode(true);
  };

  const handleDeleteMatchRow = (subTab: "local" | "online", index: number) => {
    if (subTab === "local") {
      const updated = localScanned.filter((_, i) => i !== index);
      setLocalScanned(updated);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(updated));
    } else {
      const updated = onlineScanned.filter((_, i) => i !== index);
      setOnlineScanned(updated);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(updated));
    }
  };

  const clearScannedData = () => {
    setLocalScanned([]);
    setOnlineScanned([]);
    setLocalImage(null);
    setOnlineImage(null);
    setLocalText("");
    setOnlineText("");
    localStorage.removeItem("odds_local_scanned");
    localStorage.removeItem("odds_online_scanned");
    localStorage.removeItem("odds_local_text");
    localStorage.removeItem("odds_online_text");
  };

  const clearHistory = () => {
    setHistory([]);
    localStorage.removeItem("odds_saved_history_tables_v3");
  };

  const handleCopyComparisonSummary = async () => {
    if (!result) return;
    const discrepantMatches = result.matches?.filter((m) => m.hasDiscrepancy) || [];
    const lines = [
      `📊 Football Odds Comparison (${new Date().toLocaleString()})`,
      `Summary: ${result.summary}`,
      "",
      ...(discrepantMatches.length > 0
        ? [
            `⚠️ Discrepant Matches (${discrepantMatches.length}):`,
            ...discrepantMatches.map(
              (m, idx) =>
                `${idx + 1}. [${m.time}] ${m.homeTeam} vs ${m.awayTeam}\n   Local: Body ${m.local?.handicap || "-"} (${m.local?.homeOdds || "-"}/${m.local?.awayOdds || "-"}) | G ${m.local?.goalLine || "-"}\n   Online: Body ${m.online?.handicap || "-"} (${m.online?.homeOdds || "-"}/${m.online?.awayOdds || "-"}) | G ${m.online?.goalLine || "-"}\n   Note: ${m.discrepancyNote}`
            ),
          ]
        : ["✅ No major discrepancies found."]),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  const isLight = theme === "light";

  /** Rows are displayed grouped under their league header, in the order the
   *  sheet prints them. */
  const groupByDefaultLeague = (matches: ScannedMatch[]) => {
    const groups: { [league: string]: Array<{ match: ScannedMatch; globalIndex: number }> } = {};
    matches.forEach((match, globalIndex) => {
      const league = match.league?.trim() || (language === "mm" ? "အထွေထွေလိဂ်" : "General League");
      if (!groups[league]) groups[league] = [];
      groups[league].push({ match, globalIndex });
    });
    return groups;
  };

  const currentScannedList = scanSubTab === "local" ? localScanned : onlineScanned;
  const currentReferenceImage = scanSubTab === "local" ? localImage : onlineImage;

  /**
   * The sheet prints an "↑" immediately to the RIGHT of the team name that owns
   * Body 2. We render that arrow inline after the team name, so no extra column
   * is needed — the arrow alone tells you which side carries the price.
   */

  /** Body 1 and Body 2 are printed in the same unit (e.g. "1 -70"), so a
   *  price change is simply "did the text change?". */
  const hasChange = (current?: string, previous?: string) => {
    const a = (current || "").trim();
    const b = (previous || "").trim();
    return !!b && a !== b;
  };

  const TRACKED_FIELDS = ["handicap", "awayOdds", "goalLine", "goalDown"] as const;

  const changedFields = (m: ScannedMatch) =>
    TRACKED_FIELDS.filter((f) => hasChange(m[f], m[`prev${f[0].toUpperCase()}${f.slice(1)}` as keyof ScannedMatch] as string));

  const changedCount = (list: ScannedMatch[]) => list.filter((m) => changedFields(m).length > 0).length;

  const currentChangedCount = changedCount(currentScannedList);

  /**
   * Freezes the current prices as "before 5:30pm" and clears any old baseline,
   * so the next scan can be compared against it. Call this before re-scanning.
   */
  const snapshotBaseline = (subTab: "local" | "online") => {
    const list = subTab === "local" ? localScanned : onlineScanned;
    const stamped = list.map((m) => ({
      ...m,
      prevHandicap: m.handicap,
      prevAwayOdds: m.awayOdds,
      prevGoalLine: m.goalLine,
      prevGoalDown: m.goalDown,
    }));
    if (subTab === "local") {
      setLocalScanned(stamped);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(stamped));
    } else {
      setOnlineScanned(stamped);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(stamped));
    }
    setToastMsg(t("baselineSaved"));
    setTimeout(() => setToastMsg(null), 2600);
  };

  const clearChanges = (subTab: "local" | "online") => {
    const list = subTab === "local" ? localScanned : onlineScanned;
    const cleared = list.map(({ prevHandicap, prevHomeOdds, prevAwayOdds, prevGoalLine, prevGoalDown, prevOverOdds, prevUnderOdds, ...rest }) => rest);
    if (subTab === "local") {
      setLocalScanned(cleared);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(cleared));
    } else {
      setOnlineScanned(cleared);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(cleared));
    }
  };

  /**
   * The menu shows whether the selected provider actually has a key. Only a
   * masked tail is ever rendered, so nothing usable leaks on screen.
   */
  const activeKey = (apiProvider === "openrouter" ? openRouterApiKey : geminiApiKey).trim();
  const keyActive = activeKey.length > 0;
  const maskedKey = keyActive
    ? `${activeKey.slice(0, 4)}••••••${activeKey.slice(-4)}`
    : "";

  /**
   * Light mode has a white page, so the 400/500 emerald and amber the dark
   * theme uses fall to ~2:1 contrast and read as washed-out. These pair helpers
   * keep the same hue but drop to the 600/700 shade on light backgrounds.
   */
  const accent = (dark: string, light: string) => (isLight ? light : dark);
  const GOOD = "text-emerald-600";
  const WARN = "text-amber-600";
  const goodText = accent("text-emerald-500", GOOD);
  const goodSoftText = accent("text-emerald-400", GOOD);
  const warnText = accent("text-amber-500", WARN);
  const goodChip = isLight
    ? "bg-emerald-50 text-emerald-700 border-emerald-300"
    : "bg-emerald-500/15 text-emerald-500 border-emerald-500/30";
  const warnChip = isLight
    ? "bg-amber-50 text-amber-700 border-amber-300"
    : "bg-amber-500/15 text-amber-500 border-amber-500/30";

  return (
    <div
      className={`h-screen overflow-hidden flex flex-col md:flex-row font-sans text-base transition-colors duration-200 ${
        isLight
          ? "bg-slate-50 text-slate-900"
          : "bg-slate-950 text-slate-100 selection:bg-emerald-500 selection:text-slate-950"
      }`}
    >
      {/* LEFT SIDEBAR MENU — pinned: it never scrolls with the page. */}
      <aside
        className={`w-full md:w-72 border-r shrink-0 flex flex-col transition-colors duration-200 z-30 md:h-screen ${
          isLight ? "bg-white border-slate-200 shadow-sm" : "bg-slate-900 border-slate-800"
        }`}
      >
        <div
          className={`p-5 border-b flex items-center justify-between ${
            isLight ? "border-slate-200" : "border-slate-800/60"
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-400 flex items-center justify-center shadow-md shadow-emerald-500/20">
              <ArrowRightLeft className="w-5 h-5 text-slate-950" strokeWidth={2.6} />
            </div>
            <div>
              <h1
                className={`font-bold text-sm leading-tight ${
                  isLight
                    ? "text-slate-900"
                    : "bg-gradient-to-r from-emerald-400 to-teal-200 bg-clip-text text-transparent"
                }`}
              >
                {t("appName")}
              </h1>
              <span className={`text-xs font-medium ${goodText}`}>{t("appSub")}</span>
            </div>
          </div>
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className={`md:hidden p-2 rounded-lg ${
              isLight ? "bg-slate-100 text-slate-700" : "bg-slate-800 text-slate-200"
            }`}
          >
            {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>
        </div>

        <nav
          className={`p-4 space-y-2.5 flex-1 overflow-y-auto ${
            mobileMenuOpen ? "block" : "hidden md:block"
          }`}
        >
          <button
            onClick={() => {
              setActiveTab("dashboard");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center justify-between px-4 py-3.5 rounded-xl font-bold text-sm transition ${
              activeTab === "dashboard"
                ? "bg-emerald-500 text-slate-950 font-bold shadow-md shadow-emerald-500/20"
                : isLight
                ? "hover:bg-slate-100 text-slate-700"
                : "hover:bg-slate-800/80 text-slate-200"
            }`}
          >
            <div className="flex items-center gap-3.5">
              <LayoutDashboard className="w-5 h-5" strokeWidth={2.4} />
              <span>{t("dash")}</span>
            </div>
            <ChevronRight className="w-4 h-4 opacity-60" strokeWidth={2.6} />
          </button>

          <button
            onClick={() => {
              setActiveTab("scan");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center justify-between px-4 py-3.5 rounded-xl font-bold text-sm transition ${
              activeTab === "scan"
                ? "bg-emerald-500 text-slate-950 font-bold shadow-md shadow-emerald-500/20"
                : isLight
                ? "hover:bg-slate-100 text-slate-700"
                : "hover:bg-slate-800/80 text-slate-200"
            }`}
          >
            <div className="flex items-center gap-3.5">
              <ScanText className="w-5 h-5" strokeWidth={2.4} />
              <span>{t("scan")}</span>
            </div>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-mono ${
                activeTab === "scan"
                  ? "bg-slate-950/20 text-slate-950"
                  : isLight ? "bg-emerald-50 text-emerald-700" : "bg-emerald-500/20 text-emerald-500"
              }`}
            >
              {localScanned.length + onlineScanned.length}
            </span>
          </button>

          <button
            onClick={() => {
              setActiveTab("compare");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center justify-between px-4 py-3.5 rounded-xl font-bold text-sm transition ${
              activeTab === "compare"
                ? "bg-emerald-500 text-slate-950 font-bold shadow-md shadow-emerald-500/20"
                : isLight
                ? "hover:bg-slate-100 text-slate-700"
                : "hover:bg-slate-800/80 text-slate-200"
            }`}
          >
            <div className="flex items-center gap-3.5">
              <Scale className="w-5 h-5" strokeWidth={2.4} />
              <span>{t("compare")}</span>
            </div>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-mono ${
                activeTab === "compare"
                  ? "bg-slate-950/20 text-slate-950"
                  : isLight ? "bg-amber-50 text-amber-700" : "bg-amber-500/20 text-amber-500"
              }`}
            >
              {result?.matches?.filter((m) => m.hasDiscrepancy).length || 0}
            </span>
          </button>

          <button
            onClick={() => {
              setActiveTab("history");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center justify-between px-4 py-3.5 rounded-xl font-bold text-sm transition ${
              activeTab === "history"
                ? "bg-emerald-500 text-slate-950 font-bold shadow-md shadow-emerald-500/20"
                : isLight
                ? "hover:bg-slate-100 text-slate-700"
                : "hover:bg-slate-800/80 text-slate-200"
            }`}
          >
            <div className="flex items-center gap-3.5">
              <History className="w-5 h-5" strokeWidth={2.4} />
              <span>{t("history")}</span>
            </div>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-mono ${
                activeTab === "history"
                  ? "bg-slate-950/20 text-slate-950"
                  : isLight
                  ? "bg-slate-200 text-slate-700"
                  : "bg-slate-700 text-slate-300"
              }`}
            >
              {history.length}
            </span>
          </button>

          <button
            onClick={() => {
              setActiveTab("teamNames");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center justify-between px-4 py-3.5 rounded-xl font-bold text-sm transition ${
              activeTab === "teamNames"
                ? "bg-emerald-500 text-slate-950 font-bold shadow-md shadow-emerald-500/20"
                : isLight
                ? "hover:bg-slate-100 text-slate-700"
                : "hover:bg-slate-800/80 text-slate-200"
            }`}
          >
            <div className="flex items-center gap-3.5">
              <Users className="w-5 h-5" strokeWidth={2.4} />
              <span>{language === "mm" ? "အသင်းနာမည်များ" : "Team Names"}</span>
            </div>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-mono ${
                activeTab === "teamNames"
                  ? "bg-slate-950/20 text-slate-950"
                  : isLight
                  ? "bg-slate-200 text-slate-700"
                  : "bg-slate-700 text-slate-300"
              }`}
            >
              {leagueTeams.reduce((sum, g) => sum + g.teams.length, 0)}
            </span>
          </button>

          <button
            onClick={() => {
              setActiveTab("settings");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center justify-between px-4 py-3.5 rounded-xl font-bold text-sm transition ${
              activeTab === "settings"
                ? "bg-emerald-500 text-slate-950 font-bold shadow-md shadow-emerald-500/20"
                : isLight
                ? "hover:bg-slate-100 text-slate-700"
                : "hover:bg-slate-800/80 text-slate-200"
            }`}
          >
            <div className="flex items-center gap-3.5">
              <SettingsIcon className="w-5 h-5" strokeWidth={2.4} />
              <span>{t("settings")}</span>
            </div>
            <ChevronRight className="w-4 h-4 opacity-60" strokeWidth={2.6} />
          </button>
        </nav>

        {/* API key status sits at the foot of the menu, drawn as one quiet row
            in the same visual language as the nav items above it. A boxed card
            here read as a separate widget and fought the menu; a status dot
            carries the active/inactive meaning on its own. */}
        <div
          className={`px-4 py-3 border-t shrink-0 ${mobileMenuOpen ? "block" : "hidden md:block"} ${
            isLight ? "border-slate-200" : "border-slate-800/60"
          }`}
        >
          <button
            onClick={() => {
              setActiveTab("settings");
              setMobileMenuOpen(false);
            }}
            title={
              keyActive
                ? language === "mm"
                  ? "API Key အသက်ဝင်နေသည် — ပြင်ရန် နှိပ်ပါ"
                  : "API key is active — click to change"
                : language === "mm"
                ? "API Key မရှိပါ — နှိပ်ပြီး ထည့်ပါ"
                : "No API key — click to add one"
            }
            className={`group w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
              isLight ? "hover:bg-slate-100" : "hover:bg-slate-800/70"
            }`}
          >
            <span
              className={`relative flex items-center justify-center w-8 h-8 rounded-lg shrink-0 ${
                isLight ? "bg-slate-100 group-hover:bg-white" : "bg-slate-800 group-hover:bg-slate-700"
              }`}
            >
              <Key
                className={`w-4 h-4 ${
                  keyActive ? goodText : isLight ? "text-slate-400" : "text-slate-500"
                }`}
                strokeWidth={2.6}
              />
              {/* the dot is the status: filled green when a key exists */}
              <span
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 ${
                  isLight ? "border-white" : "border-slate-900"
                } ${
                  keyActive
                    ? "bg-emerald-500"
                    : isLight
                    ? "bg-slate-300"
                    : "bg-slate-600"
                }`}
              />
            </span>

            <span className="min-w-0 flex-1">
              <span
                className={`block text-xs font-bold leading-tight truncate ${
                  isLight ? "text-slate-800" : "text-slate-100"
                }`}
              >
                {apiProvider === "openrouter" ? "OpenRouter" : "Google Gemini"}
              </span>
              <span
                className={`mt-0.5 block text-[11px] font-medium leading-tight truncate ${
                  keyActive
                    ? isLight
                      ? "text-slate-500 font-mono"
                      : "text-slate-400 font-mono"
                    : warnText
                }`}
              >
                {keyActive
                  ? maskedKey
                  : language === "mm"
                  ? "Key မရှိသေးပါ"
                  : "No key set"}
              </span>
            </span>

            <ChevronRight className="w-4 h-4 opacity-0 group-hover:opacity-60 transition shrink-0" />
          </button>
        </div>

      </aside>

      {/* Main Content Area — the only column that scrolls. */}
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        {/* Top bar */}
        <header
          className={`px-8 py-4 flex items-center justify-between sticky top-0 z-20 backdrop-blur border-b ${
            isLight ? "bg-white/90 border-slate-200" : "bg-slate-900/90 border-slate-800"
          }`}
        >
          <div className="flex items-center gap-2">
            <span
              className={`text-sm font-bold uppercase tracking-wide ${
                isLight ? "text-slate-700" : "text-slate-300"
              }`}
            >
              {activeTab === "dashboard" && t("dash")}
              {activeTab === "scan" && t("scan")}
              {activeTab === "compare" && t("compare")}
              {activeTab === "history" && t("history")}
              {activeTab === "teamNames" && (language === "mm" ? "အသင်းနာမည်များ" : "Team Names")}
              {activeTab === "settings" && t("settings")}
            </span>
          </div>
        </header>

        {/* Content Body: the scan tab spans the full width so the odds table
            fits without a horizontal scrollbar (only the table scrolls). */}
        <main
          className={`flex-1 min-w-0 p-6 md:p-10 w-full mx-auto space-y-8 ${
            activeTab === "scan" ? "max-w-none" : "max-w-7xl"
          }`}
        >
          {toastMsg && (
            <div className={`fixed bottom-6 right-6 z-50 rounded-xl px-4 py-3 text-sm font-medium shadow-lg border animate-fadeIn ${isLight ? "bg-white text-emerald-700 border-emerald-300" : "bg-emerald-500/15 border-emerald-500/40 text-emerald-400"}`}>
              ✓ {toastMsg}
            </div>
          )}
          {error && (
            <div
              className={`rounded-2xl p-4 text-sm flex items-center justify-between gap-3 border ${
                isLight
                  ? "bg-red-50 border-red-200 text-red-700"
                  : "bg-red-950/40 border-red-500/30 text-red-300"
              }`}
            >
              <div className="flex items-center gap-3">
                <ShieldAlert className="w-5 h-5 text-red-500 shrink-0" />
                <p>{error}</p>
              </div>
              <button
                onClick={() => setError(null)}
                className="p-1 rounded hover:bg-red-500/10"
                aria-label="Dismiss error"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* TAB 1: DASHBOARD */}
          {activeTab === "dashboard" && (
            <div className="space-y-8 animate-fadeIn">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                {/* Local Upload */}
                <div
                  onPaste={(e) => handleImagePaste(e, "local")}
                  className={`border rounded-3xl p-7 shadow-xl relative overflow-hidden transition-all duration-300 hover:shadow-2xl hover:border-emerald-500/60 ${
                    isLight
                      ? "bg-white border-emerald-500/30"
                      : "bg-gradient-to-b from-slate-900/90 to-slate-950/90 border-emerald-500/40"
                  }`}
                >
                  <div className="absolute top-0 right-0 bg-gradient-to-l from-emerald-500/30 to-teal-500/10 ${goodSoftText} text-xs font-bold px-4 py-2 rounded-bl-2xl uppercase border-l border-b border-emerald-500/30 backdrop-blur-sm">
                    {language === "mm" ? "Local Baseline (အတည်)" : "Local Baseline"}
                  </div>
                  <div className="flex items-center gap-3.5 mb-5">
                    <div className={`p-3 rounded-xl ${isLight ? "bg-emerald-50 text-emerald-700" : "bg-emerald-500/10 text-emerald-500"}`}>
                      <FileText className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className={`font-bold text-base ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                        {t("localTitle")}
                      </h3>
                      <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {t("localSub")}
                      </p>
                    </div>
                  </div>

                  <div
                    className={`border-2 border-dashed rounded-xl p-6 text-center transition cursor-pointer relative ${
                      isLight
                        ? "border-slate-300 hover:border-emerald-500 bg-slate-50"
                        : "border-slate-700 hover:border-emerald-500/50 bg-slate-950/40"
                    }`}
                  >
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => handleImageUpload(e, "local")}
                      className="absolute inset-0 opacity-0 cursor-pointer"
                    />
                    {localImage ? (
                      <div className="space-y-2.5 relative z-10 pointer-events-none">
                        <img
                          src={localImage}
                          alt="Local"
                          className="max-h-40 mx-auto rounded object-contain border border-slate-700"
                        />
                        <div className="flex items-center justify-center gap-3 pointer-events-auto">
                          <p className={`text-sm font-medium ${goodText}`}>
                            {language === "mm" ? "ပုံတင်ပြီးပါပြီ" : "Image uploaded"}
                          </p>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setLocalImage(null);
                            }}
                            className="px-2.5 py-1 rounded-lg text-xs bg-red-500/15 text-red-400 hover:bg-red-500/25"
                          >
                            {language === "mm" ? "ပုံဖယ်ရန်" : "Remove"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2 py-4">
                        <ImageIcon className="w-8 h-8 mx-auto text-slate-400" />
                        <p className={`text-sm font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                          {t("localUploadPrompt")}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="mt-4">
                    <textarea
                      value={localText}
                      onChange={(e) => {
                        setLocalText(e.target.value);
                        safeSetLocalStorage("odds_local_text", e.target.value);
                      }}
                      placeholder={t("localTextPlaceholder")}
                      rows={3}
                      className={`w-full rounded-xl p-3.5 text-sm border transition resize-none ${
                        isLight
                          ? "bg-slate-50 border-slate-200 text-slate-900"
                          : "bg-slate-950 border-slate-800 text-slate-100 focus:border-emerald-500"
                      }`}
                    />
                  </div>

                  <div className="mt-5">
                    <button
                      onClick={handleScanLocal}
                      disabled={loadingLocal || loadingBoth}
                      className={`w-full py-4 rounded-2xl font-bold text-sm transition-all duration-300 flex flex-col items-center justify-center gap-1.5 cursor-pointer shadow-lg relative overflow-hidden ${
                        loadingLocal
                          ? "bg-emerald-950/80 border-2 border-emerald-500 text-emerald-300 shadow-emerald-500/20 cursor-wait"
                          : "bg-emerald-500 text-slate-950 hover:bg-emerald-400 shadow-emerald-500/30 hover:scale-[1.01]"
                      }`}
                    >
                      {loadingLocal ? (
                        <>
                          <div className="flex items-center gap-2.5">
                            <Sparkles className={`w-5 h-5 animate-spin ${goodSoftText}`} />
                            <span>{language === "mm" ? "Local စကန်ဖတ်နေသည်..." : "Scanning Local..."}</span>
                            <span className="font-mono bg-emerald-500/20 px-2 py-0.5 rounded text-xs text-emerald-300">
                              {localProgress}%
                            </span>
                            <span className={`font-mono text-xs ${goodSoftText}`}>{scanElapsed}s</span>
                          </div>
                          <div className="absolute bottom-0 left-0 right-0 h-1 bg-slate-900 overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-emerald-400 to-teal-300 transition-all duration-300"
                              style={{ width: `${localProgress}%` }}
                            />
                          </div>
                        </>
                      ) : (
                        <div className="flex items-center gap-2.5">
                          <ScanText className="w-5 h-5" />
                          <span>{t("scanLocalBtn")}</span>
                        </div>
                      )}
                    </button>
                  </div>
                </div>

                {/* Online Upload */}
                <div
                  onPaste={(e) => handleImagePaste(e, "online")}
                  className={`border rounded-3xl p-7 shadow-xl relative overflow-hidden transition-all duration-300 hover:shadow-2xl hover:border-sky-500/60 ${
                    isLight
                      ? "bg-white border-sky-500/30"
                      : "bg-gradient-to-b from-slate-900/90 to-slate-950/90 border-sky-500/40"
                  }`}
                >
                  <div className="absolute top-0 right-0 bg-gradient-to-l from-sky-500/30 to-blue-500/10 text-sky-400 text-xs font-bold px-4 py-2 rounded-bl-2xl uppercase border-l border-b border-sky-500/30 backdrop-blur-sm">
                    Online Website
                  </div>
                  <div className="flex items-center gap-3.5 mb-5">
                    <div className="p-3 rounded-xl bg-sky-500/10 text-sky-500">
                      <ExternalLink className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className={`font-bold text-base ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                        {t("onlineTitle")}
                      </h3>
                      <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {t("onlineSub")}
                      </p>
                    </div>
                  </div>

                  <div
                    className={`border-2 border-dashed rounded-xl p-6 text-center transition cursor-pointer relative ${
                      isLight
                        ? "border-slate-300 hover:border-sky-500 bg-slate-50"
                        : "border-slate-700 hover:border-sky-500/50 bg-slate-950/40"
                    }`}
                  >
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => handleImageUpload(e, "online")}
                      className="absolute inset-0 opacity-0 cursor-pointer"
                    />
                    {onlineImage ? (
                      <div className="space-y-2.5 relative z-10 pointer-events-none">
                        <img
                          src={onlineImage}
                          alt="Online"
                          className="max-h-40 mx-auto rounded object-contain border border-slate-700"
                        />
                        <div className="flex items-center justify-center gap-3 pointer-events-auto">
                          <p className="text-sm text-sky-500 font-medium">
                            {language === "mm" ? "ပုံတင်ပြီးပါပြီ" : "Image uploaded"}
                          </p>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOnlineImage(null);
                            }}
                            className="px-2.5 py-1 rounded-lg text-xs bg-red-500/15 text-red-400 hover:bg-red-500/25"
                          >
                            {language === "mm" ? "ပုံဖယ်ရန်" : "Remove"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2 py-4">
                        <ImageIcon className="w-8 h-8 mx-auto text-slate-400" />
                        <p className={`text-sm font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                          {t("onlineUploadPrompt")}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="mt-4">
                    <textarea
                      value={onlineText}
                      onChange={(e) => {
                        setOnlineText(e.target.value);
                        safeSetLocalStorage("odds_online_text", e.target.value);
                      }}
                      placeholder={t("onlineTextPlaceholder")}
                      rows={3}
                      className={`w-full rounded-xl p-3.5 text-sm border transition resize-none ${
                        isLight
                          ? "bg-slate-50 border-slate-200 text-slate-900"
                          : "bg-slate-950 border-slate-800 text-slate-100 focus:border-sky-500"
                      }`}
                    />
                  </div>

                  <div className="mt-5">
                    <button
                      onClick={handleScanOnline}
                      disabled={loadingOnline || loadingBoth}
                      className={`w-full py-4 rounded-2xl font-bold text-sm transition-all duration-300 flex flex-col items-center justify-center gap-1.5 cursor-pointer shadow-lg relative overflow-hidden ${
                        loadingOnline
                          ? "bg-sky-950/80 border-2 border-sky-500 text-sky-300 shadow-sky-500/20 cursor-wait"
                          : "bg-sky-500 text-slate-950 hover:bg-sky-400 shadow-sky-500/30 hover:scale-[1.01]"
                      }`}
                    >
                      {loadingOnline ? (
                        <>
                          <div className="flex items-center gap-2.5">
                            <Sparkles className="w-5 h-5 animate-spin text-sky-400" />
                            <span>{language === "mm" ? "Online စကန်ဖတ်နေသည်..." : "Scanning Online..."}</span>
                            <span className="font-mono bg-sky-500/20 px-2 py-0.5 rounded text-xs text-sky-300">
                              {onlineProgress}%
                            </span>
                            <span className="font-mono text-xs text-sky-400/80">{scanElapsed}s</span>
                          </div>
                          <div className="absolute bottom-0 left-0 right-0 h-1 bg-slate-900 overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-sky-400 to-blue-300 transition-all duration-300"
                              style={{ width: `${onlineProgress}%` }}
                            />
                          </div>
                        </>
                      ) : (
                        <div className="flex items-center gap-2.5">
                          <ScanText className="w-5 h-5" />
                          <span>{t("scanOnlineBtn")}</span>
                        </div>
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* Scan Both */}
              <div className="flex justify-center pt-4">
                <button
                  onClick={handleScanBoth}
                  disabled={loadingBoth || loadingLocal || loadingOnline}
                  className={`px-10 py-4 rounded-2xl font-bold text-sm shadow-xl transition flex items-center gap-3 cursor-pointer ${
                    loadingBoth
                      ? "bg-gradient-to-r from-emerald-500/20 to-teal-500/20 border border-emerald-500/40 text-emerald-300 cursor-wait shadow-emerald-500/10"
                      : "bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 hover:from-emerald-400 hover:to-teal-400 shadow-emerald-500/20"
                  }`}
                >
                  {loadingBoth ? (
                    <div className="flex items-center gap-2.5">
                      <Sparkles className={`w-5 h-5 animate-spin ${goodSoftText}`} />
                      <span>
                        {language === "mm" ? "စာရွက်နှစ်ခုလုံး စကန်ဖတ်နေသည်..." : "Scanning Both Sheets..."}
                      </span>
                      <span className="font-mono bg-emerald-500/20 px-2 py-0.5 rounded text-xs text-emerald-300">
                        {bothProgress}%
                      </span>
                      <span className={`font-mono text-xs ${goodSoftText}`}>{scanElapsed}s</span>
                    </div>
                  ) : (
                    <>
                      <ScanText className="w-5 h-5" />
                      {t("scanBothBtn")}
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: SCAN RESULT & SEAMLESS EDIT MODE */}
          {activeTab === "scan" && (
            <div className="space-y-6 animate-fadeIn">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className={`font-bold text-lg ${isLight ? "text-slate-900" : "text-white"}`}>
                    {language === "mm" ? "စကန်ဖတ်ထားသော ဇယား (Scan Result Table)" : "Scan Result Table"}
                  </h2>
                  <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "စာရွက်မှားဖတ်မိပါက အတန်းကို နှစ်ချက်နှိပ်၍ တိုက်ရိုက်ပြင်ဆင်/ထပ်ထည့်နိုင်သည်"
                      : "Double-click a row to edit it in place"}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {currentReferenceImage && (
                    <button
                      onClick={() => setShowReferenceImage(!showReferenceImage)}
                      className={`px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                        showReferenceImage
                          ? "bg-sky-500 text-slate-950"
                          : isLight
                          ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                          : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                      }`}
                    >
                      <ZoomIn className="w-4 h-4" />
                      <span>{language === "mm" ? "မူရင်းပုံကြည့်ရန်" : "Reference Image"}</span>
                    </button>
                  )}

                  <button
                    onClick={() => handleAddMatchRow(scanSubTab)}
                    className={`px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                      isLight
                        ? "bg-emerald-100 text-emerald-700 hover:bg-emerald-200"
                        : "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 border border-emerald-500/30"
                    }`}
                  >
                    <Plus className="w-4 h-4" />
                    <span>{language === "mm" ? "ပွဲထည့်မည်" : "Add Match"}</span>
                  </button>

                  {/* Edit mode is entered by double-clicking a row in the table
                      (and left the same way); there is no dedicated toggle. */}

                  <button
                    onClick={clearScannedData}
                    title={language === "mm" ? "စကန်ဒေတာများ ဖျက်မည်" : "Clear Scanned Data"}
                    className={`px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                      isLight
                        ? "bg-red-100 text-red-700 hover:bg-red-200"
                        : "bg-red-950/60 text-red-300 hover:bg-red-900/60 border border-red-500/30"
                    }`}
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>{language === "mm" ? "ဖျက်မည်" : "Clear"}</span>
                  </button>

                  <div
                    className={`p-1.5 rounded-2xl border flex items-center gap-1.5 ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900 border-slate-800"
                    }`}
                  >
                    <button
                      onClick={() => setScanSubTab("local")}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition ${
                        scanSubTab === "local"
                          ? "bg-emerald-500 text-slate-950 shadow-sm"
                          : isLight
                          ? "text-slate-700 hover:bg-slate-100"
                          : "text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      Local Baseline ({localScanned.length})
                    </button>
                    <button
                      onClick={() => setScanSubTab("online")}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition ${
                        scanSubTab === "online"
                          ? "bg-sky-500 text-slate-950 shadow-sm"
                          : isLight
                          ? "text-slate-700 hover:bg-slate-100"
                          : "text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      Online Website ({onlineScanned.length})
                    </button>
                  </div>
                </div>
              </div>

              {showReferenceImage && currentReferenceImage && (
                <div
                  className={`border rounded-2xl p-4 ${
                    isLight ? "bg-white border-slate-200" : "bg-slate-900 border-slate-800"
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-sky-400">
                      {scanSubTab === "local" ? "Local Baseline Image" : "Online Website Image"}
                    </span>
                    <button
                      onClick={() => setShowReferenceImage(false)}
                      className="text-xs text-slate-400 hover:text-slate-200"
                    >
                      {language === "mm" ? "ပိတ်ရန်" : "Close"}
                    </button>
                  </div>
                  <img
                    src={currentReferenceImage}
                    alt="Reference"
                    className="max-h-96 mx-auto rounded-lg object-contain border border-slate-700"
                  />
                </div>
              )}

              {currentScannedList.length === 0 ? (
                <div
                  className={`text-center py-20 rounded-2xl border ${
                    isLight ? "bg-white border-slate-200" : "bg-slate-900/40 border-slate-800"
                  }`}
                >
                  <ScanText className="w-12 h-12 text-slate-500 mx-auto mb-3" />
                  <p className={`text-base font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                    {language === "mm"
                      ? "ဒေတာ မရှိသေးပါ။ Dashboard တွင် Scan ဖတ်ပါ (သို့) 'ပွဲထည့်မည်' ဖြင့် ကိုယ်တိုင်ထည့်ပါ။"
                      : "No matches yet. Scan from Dashboard or click 'Add Match'."}
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  <div
                    className={`border rounded-2xl p-6 shadow-md overflow-hidden ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/90 border-slate-800"
                    }`}
                  >
                    <div
                      className={`flex items-center justify-between mb-4 pb-3 border-b ${
                        isLight ? "border-slate-200" : "border-slate-800"
                      }`}
                    >
                      <h3
                        className={`font-bold text-sm flex items-center gap-2.5 ${
                          scanSubTab === "local" ? goodText : isLight ? "text-sky-700" : "text-sky-500"
                        }`}
                      >
                        <FileText className="w-4 h-4" />
                        {scanSubTab === "local" ? "Local Baseline Odds Sheet" : "Online Website Odds Sheet"}
                      </h3>
                      <span className={`text-xs font-mono ${warnText}`}>
                        {isEditMode
                          ? language === "mm"
                            ? "ပြင်ဆင်ရန် အတန်းကို နှစ်ချက်နှိပ်ပါ"
                            : "Seamless Editing Active"
                          : language === "mm"
                          ? "Clean View Mode"
                          : "View Mode"}
                      </span>
                    </div>

                    {/* Price-change toolbar: freeze today's prices, re-scan, then
                        the changed rows are struck through and shown in red. */}
                    <div
                      className={`flex flex-wrap items-center gap-2 mb-3 p-2 rounded-xl border ${
                        isLight ? "bg-slate-50 border-slate-200" : "bg-slate-950/60 border-slate-800"
                      }`}
                    >
                      <button
                        onClick={() => snapshotBaseline(scanSubTab)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-400 text-xs font-semibold hover:bg-amber-500/25 transition-colors"
                        title={t("baselineHelp")}
                      >
                        <History className="w-3.5 h-3.5" />
                        {t("baselineSave")}
                      </button>
                      <span
                        className={`text-xs px-2.5 py-1.5 rounded-lg font-mono ${
                          currentChangedCount > 0
                            ? "bg-red-500/15 text-red-400 border border-red-500/40"
                            : isLight
                            ? "text-slate-500"
                            : "text-slate-500"
                        }`}
                      >
                        {currentChangedCount > 0
                          ? `${currentChangedCount} ${t("changedRows")}`
                          : t("noChange")}
                      </span>
                      {currentChangedCount > 0 && (
                        <button
                          onClick={() => clearChanges(scanSubTab)}
                          className={`text-xs px-2.5 py-1.5 rounded-lg border transition-colors ${
                            isLight
                              ? "border-slate-300 text-slate-600 hover:bg-slate-100"
                              : "border-slate-700 text-slate-400 hover:bg-slate-800"
                          }`}
                        >
                          {t("clearChanges")}
                        </button>
                      )}
                    </div>

                    <div className="w-full overflow-x-auto">
                      <table className="w-full min-w-[840px] text-left text-sm border-collapse table-fixed">
                        {/* One grid for both modes: entering or leaving edit
                            mode must not shift a single column, so the widths
                            never depend on isEditMode. */}
                        <colgroup>
                          {/* 9 + 19 + 19 + 13 + 13 + 13 + 14 = 100 */}
                          <col className="w-[9%]" />
                          <col className="w-[19%]" />
                          <col className="w-[19%]" />
                          <col className="w-[13%]" />
                          <col className="w-[13%]" />
                          <col className="w-[13%]" />
                          <col className="w-[14%]" />
                        </colgroup>
                        <thead>
                          <tr
                            className={`border-b ${
                              isLight
                                ? "bg-slate-100 text-slate-800 border-slate-300"
                                : "bg-slate-950 text-slate-200 border-slate-700"
                            }`}
                          >
                            <th className="py-3 px-2 border border-slate-700/30 text-center">အချိန်</th>
                            <th className="py-3 px-3 border border-slate-700/30">အိမ်ရှင် (Home)</th>
                            <th className="py-3 px-3 border border-slate-700/30">ဧည့်သည် (Away)</th>
                            <th className="py-3 px-2 border border-slate-700/30 text-center">Body 1</th>
                            <th className="py-3 px-2 border border-slate-700/30 text-center">Body 2</th>
                            <th className="py-3 px-2 border border-slate-700/30 text-center">G ↑</th>
                            <th className="py-3 px-2 border border-slate-700/30 text-center">G ↓</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(groupByDefaultLeague(currentScannedList)).map(([leagueName, entries]) => (
                            <React.Fragment key={leagueName}>
                              {/* League header spans the whole grid. The column
                                  tracks are identical in both modes, so
                                  toggling edit mode never shifts a column. */}
                              <tr
                                className={`font-bold text-center ${
                                  isLight ? "bg-slate-200 text-slate-900" : "bg-slate-800 text-emerald-300"
                                }`}
                              >
                                <td
                                  colSpan={7}
                                  className="py-2.5 px-4 border border-slate-700/30 text-sm tracking-wide select-none"
                                >
                                  {leagueName}
                                </td>
                              </tr>
                              {entries.map(({ match: m, globalIndex }) => {
                                const inputClass = `w-full bg-transparent text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400 rounded px-1 ${
                                  isLight ? "text-slate-900" : "text-slate-100"
                                }`;
                                const bodyChanged = hasChange(m.handicap, m.prevHandicap);
                                const priceChanged = hasChange(m.awayOdds, m.prevAwayOdds);
                                const goalUpChanged = hasChange(m.goalLine, m.prevGoalLine);
                                const goalDownChanged = hasChange(m.goalDown, m.prevGoalDown);
                                return (
                                  <tr
                                    key={globalIndex}
                                    onDoubleClick={() => setIsEditMode(!isEditMode)}
                                    title={
                                      isEditMode
                                        ? language === "mm"
                                          ? "ထပ်နှိပ်၍ ပြပုံစံ ပြန်ကြည့်ရန်"
                                          : "Double-click to view"
                                        : language === "mm"
                                        ? "ထပ်နှိပ်၍ ပြင်ရန်"
                                        : "Double-click to edit"
                                    }
                                    className={`border-b border-slate-700/20 select-none ${
                                      isEditMode
                                        ? isLight
                                          ? "hover:bg-amber-50"
                                          : "hover:bg-slate-800/60"
                                        : isLight
                                        ? "hover:bg-slate-50"
                                        : "hover:bg-slate-800/40"
                                    }`}
                                  >
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        isLight ? "text-slate-600" : "text-slate-400"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <input
                                          type="text"
                                          value={m.time}
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "time", e.target.value)
                                          }
                                          className={`${inputClass} text-center font-mono`}
                                        />
                                      ) : (
                                        <span className="truncate">{localTimeOnly(m.time)}</span>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-2 border border-slate-700/20 font-medium">
                                      {isEditMode ? (
                                        <div className="flex items-center gap-1">
                                          {/* Nothing is marked until the user
                                              picks a side. Clicking here hands
                                              the marker to the home team. */}
                                          <button
                                            type="button"
                                            onClick={() => handlePickArrow(globalIndex, false)}
                                            title="နှိပ်ရင် ↑ ဤအသင်း (ပေါ်အသင်း) ဘက်သို့ ရောက်မည်"
                                            className={`shrink-0 w-6 h-6 rounded text-xs font-bold border ${
                                              isSet(m.homeHasArrow)
                                                ? "bg-sky-500/25 border-sky-400 text-sky-300"
                                                : "border-dashed border-slate-600 text-slate-600 hover:text-slate-400"
                                            }`}
                                          >
                                            ↑
                                          </button>
                                          <input
                                            type="text"
                                            value={m.homeTeam}
                                            placeholder="Home team"
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "homeTeam", e.target.value)
                                            }
                                            className={inputClass}
                                          />
                                        </div>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 min-w-0">
                                          {isSet(m.homeHasArrow) && (
                                            <span
                                              className="text-sky-400 font-bold leading-none shrink-0"
                                              title="ကြေးရှိသော အပေါ်အသင်း"
                                            >
                                              ↑
                                            </span>
                                          )}
                                          <span className="truncate">{m.homeTeam || "-"}</span>
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-2 border border-slate-700/20 font-medium">
                                      {isEditMode ? (
                                        <div className="flex items-center gap-1">
                                          {/* Same picker as the home cell —
                                              nothing is marked automatically. */}
                                          <button
                                            type="button"
                                            onClick={() => handlePickArrow(globalIndex, true)}
                                            title="နှိပ်ရင် ↑ ဤအသင်း (ပေါ်အသင်း) ဘက်သို့ ရောက်မည်"
                                            className={`shrink-0 w-6 h-6 rounded text-xs font-bold border ${
                                              isSet(m.awayHasArrow)
                                                ? "bg-sky-500/25 border-sky-400 text-sky-300"
                                                : "border-dashed border-slate-600 text-slate-600 hover:text-slate-400"
                                            }`}
                                          >
                                            ↑
                                          </button>
                                          <input
                                            type="text"
                                            value={m.awayTeam}
                                            placeholder="Away team"
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "awayTeam", e.target.value)
                                            }
                                            className={inputClass}
                                          />
                                        </div>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 min-w-0">
                                          {isSet(m.awayHasArrow) && (
                                            <span
                                              className="text-sky-400 font-bold leading-none shrink-0"
                                              title="ကြေးရှိသော အပေါ်အသင်း"
                                            >
                                              ↑
                                            </span>
                                          )}
                                          <span className="truncate">{m.awayTeam || "-"}</span>
                                        </span>
                                      )}
                                    </td>
                                    {/* Body 1 — မူလဂိုးလိုင်းကြေး; old price struck through, new one red */}
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        bodyChanged
                                          ? "text-red-500"
                                          : isLight
                                          ? "text-slate-900"
                                          : "text-slate-100"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <div className="flex flex-col gap-0.5 w-full min-w-0">
                                          <input
                                            type="text"
                                            value={m.handicap}
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "handicap", e.target.value)
                                            }
                                            className="w-full bg-transparent text-center font-mono text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400 rounded px-1"
                                          />
                                          <input
                                            type="text"
                                            value={m.prevHandicap || ""}
                                            placeholder="အရင်"
                                            title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                            onChange={(e) =>
                                              handleMatchFieldChange(
                                                scanSubTab,
                                                globalIndex,
                                                "prevHandicap",
                                                e.target.value
                                              )
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-[11px] line-through opacity-70 focus:outline-none focus:ring-1 focus:ring-red-400 rounded px-1 ${
                                              isLight ? "text-slate-500" : "text-slate-400"
                                            }`}
                                          />
                                        </div>
                                      ) : bodyChanged ? (
                                        // Mirrors the printed sheet: old price struck
                                        // through on the LEFT, new red price on the
                                        // RIGHT, on the same line.
                                        <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                                          <span className="line-through opacity-50 text-xs">{m.prevHandicap}</span>
                                          <span>{m.handicap}</span>
                                        </span>
                                      ) : (
                                        <span>{m.handicap || "-"}</span>
                                      )}
                                    </td>
                                    {/* Body 2 — that team's price */}
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        priceChanged
                                          ? "text-red-500 font-bold"
                                          : isLight
                                          ? "text-slate-900"
                                          : "text-slate-100"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <div className="flex flex-col gap-0.5 w-full min-w-0">
                                          <input
                                            type="text"
                                            value={m.awayOdds}
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "awayOdds", e.target.value)
                                            }
                                            className={`${inputClass} text-center font-mono`}
                                          />
                                          <input
                                            type="text"
                                            value={m.prevAwayOdds || ""}
                                            placeholder="အရင်"
                                            title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                            onChange={(e) =>
                                              handleMatchFieldChange(
                                                scanSubTab,
                                                globalIndex,
                                                "prevAwayOdds",
                                                e.target.value
                                              )
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-[11px] line-through opacity-70 focus:outline-none focus:ring-1 focus:ring-red-400 rounded px-1 ${
                                              isLight ? "text-slate-500" : "text-slate-400"
                                            }`}
                                          />
                                        </div>
                                      ) : priceChanged ? (
                                        // Mirrors the printed sheet: old price struck
                                        // through on the LEFT, new red price on the
                                        // RIGHT, on the same line.
                                        <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                                          <span className="line-through opacity-50 text-xs">{m.prevAwayOdds}</span>
                                          <span>{m.awayOdds}</span>
                                        </span>
                                      ) : (
                                        <span>{m.awayOdds || "-"}</span>
                                      )}
                                    </td>
                                    {/* G ↑ — left-hand progress column, owned by the ↑ side */}
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        goalUpChanged ? "text-red-500 font-bold" : isLight ? "text-slate-900" : "text-slate-100"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <div className="flex flex-col gap-0.5 w-full min-w-0">
                                          <input
                                            type="text"
                                            value={m.goalLine || ""}
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "goalLine", e.target.value)
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400 rounded px-1 ${
                                              isLight ? "text-slate-900" : "text-slate-100"
                                            }`}
                                          />
                                          <input
                                            type="text"
                                            value={m.prevGoalLine || ""}
                                            placeholder="အရင်"
                                            title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                            onChange={(e) =>
                                              handleMatchFieldChange(
                                                scanSubTab,
                                                globalIndex,
                                                "prevGoalLine",
                                                e.target.value
                                              )
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-[11px] line-through opacity-70 focus:outline-none focus:ring-1 focus:ring-red-400 rounded px-1 ${
                                              isLight ? "text-slate-500" : "text-slate-400"
                                            }`}
                                          />
                                        </div>
                                      ) : goalUpChanged ? (
                                        // Mirrors the printed sheet: old price struck
                                        // through on the LEFT, new red price on the
                                        // RIGHT, on the same line.
                                        <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                                          <span className="line-through opacity-50 text-xs">{m.prevGoalLine}</span>
                                          <span>{m.goalLine}</span>
                                        </span>
                                      ) : (
                                        <span>{m.goalLine || "-"}</span>
                                      )}
                                    </td>
                                    {/* G ↓ — right-hand progress column, owned by the home side */}
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        goalDownChanged ? "text-red-500 font-bold" : isLight ? "text-slate-900" : "text-slate-100"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <div className="flex flex-col gap-0.5 w-full min-w-0">
                                          <input
                                            type="text"
                                            value={m.goalDown || ""}
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "goalDown", e.target.value)
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400 rounded px-1 ${
                                              isLight ? "text-slate-900" : "text-slate-100"
                                            }`}
                                          />
                                          <input
                                            type="text"
                                            value={m.prevGoalDown || ""}
                                            placeholder="အရင်"
                                            title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                            onChange={(e) =>
                                              handleMatchFieldChange(
                                                scanSubTab,
                                                globalIndex,
                                                "prevGoalDown",
                                                e.target.value
                                              )
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-[11px] line-through opacity-70 focus:outline-none focus:ring-1 focus:ring-red-400 rounded px-1 ${
                                              isLight ? "text-slate-500" : "text-slate-400"
                                            }`}
                                          />
                                        </div>
                                      ) : goalDownChanged ? (
                                        // Mirrors the printed sheet: old price struck
                                        // through on the LEFT, new red price on the
                                        // RIGHT, on the same line.
                                        <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                                          <span className="line-through opacity-50 text-xs">{m.prevGoalDown}</span>
                                          <span>{m.goalDown}</span>
                                        </span>
                                      ) : (
                                        m.goalDown || <span className="opacity-40">-</span>
                                      )}
                                    </td>
                                    {/* The delete action floats over the last
                                        cell instead of owning a column of its
                                        own, so the grid stays fixed. The cell
                                        must be positioned itself — `absolute`
                                        would otherwise resolve against the
                                        table and stack every button. */}
                                    {isEditMode && (
                                      <td className="relative w-0 p-0 border-0">
                                        <button
                                          onClick={() => handleDeleteMatchRow(scanSubTab, globalIndex)}
                                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-red-400 hover:bg-red-500/15"
                                          title="Delete row"
                                        >
                                          <Trash2 className="w-4 h-4" />
                                        </button>
                                      </td>
                                    )}
                                  </tr>
                                );
                              })}
                            </React.Fragment>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Proceed to Compare Button */}
                  <div className="flex justify-center pt-4">
                    <button
                      onClick={handleCompareScanned}
                      disabled={compareLoading}
                      className="px-10 py-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 font-bold text-sm shadow-xl shadow-emerald-500/20 hover:from-emerald-400 hover:to-teal-400 transition disabled:opacity-50 flex items-center gap-3 cursor-pointer"
                    >
                      {compareLoading ? (
                        <>
                          <RefreshCw className="w-5 h-5 animate-spin" />
                          {language === "mm" ? "ဒေတာများကို တိုက်စစ်နေပါပြီ..." : "Comparing verified data..."}
                        </>
                      ) : (
                        <>
                          <CheckCheck className="w-5 h-5" />
                          {t("compareVerifiedBtn")}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: ODDS COMPARISON TABLE */}
          {activeTab === "compare" && (
            <div className="space-y-6 animate-fadeIn">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className={`font-bold text-base ${isLight ? "text-slate-900" : "text-white"}`}>
                    {t("compare")}
                  </h2>
                  <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "Local Baseline နှင့် Online ကြေး နှိုင်းယှဉ်ချက်"
                      : "Side-by-side comparison table"}
                  </p>
                </div>
                <div className="flex items-center gap-2.5">
                  {result && (
                    <button
                      onClick={handleCopyComparisonSummary}
                      className={`px-4 py-2 rounded-xl text-sm font-medium flex items-center gap-2 transition ${
                        isLight
                          ? "bg-emerald-100 text-emerald-700 hover:bg-emerald-200"
                          : "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 border border-emerald-500/30"
                      }`}
                    >
                      {copiedSummary ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                      {copiedSummary
                        ? language === "mm"
                          ? "Copy ကူးပြီးပါပြီ"
                          : "Copied"
                        : language === "mm"
                        ? "Summary Copy ကူးရန်"
                        : "Copy Summary"}
                    </button>
                  )}
                  <button
                    onClick={() => setActiveTab("scan")}
                    className={`px-4 py-2 rounded-xl text-sm transition ${
                      isLight
                        ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                        : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                    }`}
                  >
                    {t("backToScan")}
                  </button>
                </div>
              </div>

              {!result ? (
                <div
                  className={`text-center py-20 rounded-2xl border ${
                    isLight ? "bg-white border-slate-200" : "bg-slate-900/40 border-slate-800"
                  }`}
                >
                  <Scale className="w-12 h-12 text-slate-500 mx-auto mb-3" />
                  <p className={`text-base font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                    {language === "mm" ? "ရလဒ် မရှိသေးပါ။" : "No results yet."}
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  <div
                    className={`border rounded-2xl p-6 shadow-md ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/80 border-slate-800"
                    }`}
                  >
                    <h3 className={`text-sm font-semibold flex items-center gap-2.5 mb-3 ${goodText}`}>
                      <TrendingUp className="w-5 h-5" />
                      {language === "mm" ? "AI ခြုံငုံသုံးသပ်ချက်" : "AI Summary"}
                    </h3>
                    <p
                      className={`text-sm leading-relaxed p-4 rounded-xl border ${
                        isLight
                          ? "bg-slate-50 border-slate-200 text-slate-900"
                          : "bg-slate-950/60 border-slate-800 text-slate-100"
                      }`}
                    >
                      {result.summary}
                    </p>
                  </div>

                  <div
                    className={`p-3.5 rounded-2xl border flex items-center justify-between gap-4 ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/40 border-slate-800"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-3 text-sm">
                      <span className={isLight ? "text-slate-600 font-medium" : "text-slate-400 font-medium"}>
                        {language === "mm" ? "စစ်ထုတ်ရန်:" : "Filter:"}
                      </span>
                      <button
                        onClick={() => setComparisonFilter("all")}
                        className={`px-3.5 py-2 rounded-xl font-medium transition ${
                          comparisonFilter === "all"
                            ? "bg-emerald-500 text-slate-950 font-bold"
                            : isLight
                            ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {language === "mm" ? "အားလုံး" : "All"} ({result.matches?.length || 0})
                      </button>
                      <button
                        onClick={() => setComparisonFilter("discrepancy")}
                        className={`px-3.5 py-2 rounded-xl font-medium transition ${
                          comparisonFilter === "discrepancy"
                            ? "bg-amber-500 text-slate-950 font-bold"
                            : isLight
                            ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {language === "mm" ? "ကြေးဟ" : "Discrepant"} (
                        {result.matches?.filter((m) => m.hasDiscrepancy).length || 0})
                      </button>
                      <button
                        onClick={() => setComparisonFilter("matched")}
                        className={`px-3.5 py-2 rounded-xl font-medium transition ${
                          comparisonFilter === "matched"
                            ? "bg-teal-500 text-slate-950 font-bold"
                            : isLight
                            ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {language === "mm" ? "ကြေးတူ" : "Matched"} (
                        {result.matches?.filter((m) => !m.hasDiscrepancy).length || 0})
                      </button>
                    </div>
                  </div>

                  <div
                    className={`border rounded-2xl overflow-hidden shadow-md ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/80 border-slate-800"
                    }`}
                  >
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr
                            className={`border-b ${
                              isLight
                                ? "bg-slate-100 text-slate-800 border-slate-200"
                                : "bg-slate-950/80 text-slate-200 border-slate-800"
                            }`}
                          >
                            <th className="py-4 px-4">{language === "mm" ? "အချိန်" : "Time"}</th>
                            <th className="py-4 px-4">{language === "mm" ? "ပွဲစဉ် (Teams)" : "Match (Teams)"}</th>
                            <th className={`py-4 px-4 bg-emerald-500/10 ${goodText}`}>Local Baseline</th>
                            <th className="py-4 px-4 bg-sky-500/10 text-sky-500">Online Website</th>
                            <th className="py-4 px-4">{language === "mm" ? "အခြေအနေ" : "Status"}</th>
                            <th className="py-4 px-4">{language === "mm" ? "သုံးသပ်ချက်" : "Analysis"}</th>
                          </tr>
                        </thead>
                        <tbody className={`divide-y ${isLight ? "divide-slate-200" : "divide-slate-800/50"}`}>
                          {result.matches
                            ?.filter((m) => {
                              if (comparisonFilter === "discrepancy") return m.hasDiscrepancy;
                              if (comparisonFilter === "matched") return !m.hasDiscrepancy;
                              return true;
                            })
                            .map((m, idx) => (
                              <tr
                                key={m.id || idx}
                                className={`${
                                  m.hasDiscrepancy ? (isLight ? "bg-amber-50/60" : "bg-amber-950/10") : ""
                                } ${isLight ? "hover:bg-slate-50" : "hover:bg-slate-800/40"}`}
                              >
                                <td className={`py-4 px-4 font-mono ${isLight ? "text-slate-600" : "text-slate-400"}`}>
                                  {m.time}
                                </td>
                                <td className={`py-4 px-4 font-bold ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                                  {m.homeTeam} vs {m.awayTeam}
                                </td>
                                <td className="py-4 px-4 bg-emerald-500/5 font-mono">
                                  <span className={`font-bold ${goodText}`}>Body: {m.local?.handicap || "-"}</span>
                                  <span
                                    className={`block text-xs ${isLight ? "text-slate-600" : "text-slate-400"}`}
                                  >
                                    အိမ် {m.local?.homeOdds || "-"} / ဧည့် {m.local?.awayOdds || "-"}
                                  </span>
                                  {(m.local?.goalLine || m.local?.overOdds || m.local?.underOdds) && (
                                    <span className={`block text-xs mt-1 ${warnText}`}>
                                      G: {m.local?.goalLine || "-"} (↑{m.local?.overOdds || "-"} / ↓
                                      {m.local?.underOdds || "-"})
                                    </span>
                                  )}
                                </td>
                                <td className="py-4 px-4 bg-sky-500/5 font-mono">
                                  <span className="font-bold text-sky-500">Body: {m.online?.handicap || "-"}</span>
                                  <span
                                    className={`block text-xs ${isLight ? "text-slate-600" : "text-slate-400"}`}
                                  >
                                    အိမ် {m.online?.homeOdds || "-"} / ဧည့် {m.online?.awayOdds || "-"}
                                  </span>
                                  {(m.online?.goalLine || m.online?.overOdds || m.online?.underOdds) && (
                                    <span className={`block text-xs mt-1 ${warnText}`}>
                                      G: {m.online?.goalLine || "-"} (↑{m.online?.overOdds || "-"} / ↓
                                      {m.online?.underOdds || "-"})
                                    </span>
                                  )}
                                </td>
                                <td className="py-4 px-4">
                                  {m.hasDiscrepancy ? (
                                    <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${warnChip}`}>
                                      {language === "mm" ? "ကြေးဟ" : "Discrepant"}
                                    </span>
                                  ) : (
                                    <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${goodChip}`}>
                                      {language === "mm" ? "တူညီ" : "Matched"}
                                    </span>
                                  )}
                                </td>
                                <td
                                  className={`py-4 px-4 text-sm max-w-sm ${
                                    isLight ? "text-slate-700" : "text-slate-200"
                                  }`}
                                >
                                  {m.discrepancyNote || "-"}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: SAVED HISTORY */}
          {activeTab === "history" && (
            <div className="space-y-6 animate-fadeIn">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className={`font-bold text-base ${isLight ? "text-slate-900" : "text-white"}`}>
                    {t("history")}
                  </h2>
                  <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "ယခင်က သိမ်းဆည်းခဲ့သော မှတ်တမ်းဇယားများ"
                      : "Previously saved comparison records"}
                  </p>
                </div>
                {history.length > 0 && (
                  <button
                    onClick={clearHistory}
                    className="px-4 py-2 rounded-xl bg-red-500/10 text-red-500 text-sm hover:bg-red-500/20 transition flex items-center gap-2 font-medium"
                  >
                    <Trash2 className="w-4 h-4" />
                    {t("clearHistory")}
                  </button>
                )}
              </div>

              {history.length === 0 ? (
                <div
                  className={`text-center py-20 rounded-2xl border ${
                    isLight ? "bg-white border-slate-200" : "bg-slate-900/40 border-slate-800"
                  }`}
                >
                  <History className="w-12 h-12 text-slate-500 mx-auto mb-3" />
                  <p className={`text-base font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                    {t("noHistory")}
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {history.map((h) => (
                    <div
                      key={h.id}
                      className={`border rounded-2xl p-6 shadow-md space-y-3 ${
                        isLight ? "bg-white border-slate-200" : "bg-slate-900/70 border-slate-800"
                      }`}
                    >
                      <div
                        className={`flex items-center justify-between pb-3 border-b ${
                          isLight ? "border-slate-200" : "border-slate-800"
                        }`}
                      >
                        <div className="flex items-center gap-3.5">
                          <span className={`font-mono text-sm ${goodText}`}>{h.date}</span>
                          <span
                            className={`px-3 py-1 rounded text-xs ${
                              isLight ? "bg-slate-100 text-slate-700" : "bg-slate-800 text-slate-200"
                            }`}
                          >
                            {h.count} {language === "mm" ? "ပွဲစဉ်" : "matches"}
                          </span>
                        </div>
                        <button
                          onClick={() => {
                            setResult(h.result);
                            setLocalScanned(h.localScanned || []);
                            setOnlineScanned(h.onlineScanned || []);
                            setActiveTab("compare");
                          }}
                          className={`px-4 py-2 rounded-xl ${isLight ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100" : "bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/20"} text-sm font-medium`}
                        >
                          {t("viewTable")}
                        </button>
                      </div>
                      <p className={`text-sm ${isLight ? "text-slate-700" : "text-slate-200"}`}>{h.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 5: SETTINGS */}
          {activeTab === "teamNames" && (
            <div className="space-y-5 animate-fadeIn max-w-5xl mx-auto">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className={`font-bold text-base ${isLight ? "text-slate-900" : "text-white"}`}>
                    {language === "mm" ? "အသင်းနာမည်များ" : "Team Names"}
                  </h2>
                  <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "League တစ်ခုစီအတွက် အသင်းနာမည်များကို သီးခြား သိမ်းထားသည်။ Scan လုပ်တိုင်း သက်ဆိုင်ရာ League စာရင်းနှင့်သာ တိုက်စစ်မည်။"
                      : "Team names are stored per league, so each scan is corrected only against its own league."}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleImportTeamNamesFromScans}
                  className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium border transition ${
                    isLight
                      ? "border-slate-300 text-slate-700 hover:bg-slate-100"
                      : "border-slate-700 text-slate-200 hover:bg-slate-800"
                  }`}
                >
                  <Copy className="w-4 h-4" />
                  {language === "mm" ? "Scan မှ ကောက်ယူ" : "Import from scans"}
                </button>
              </div>

              {/* ── Search + view switch ────────────────────────────────
                  Searching reaches every league at once, so a name can be
                  found without opening each league in turn. The view switch
                  trades row density (list) for scannable tiles (grid). */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <Search
                    className={`absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 pointer-events-none ${
                      isLight ? "text-slate-400" : "text-slate-500"
                    }`}
                  />
                  <input
                    type="text"
                    value={teamSearch}
                    onChange={(e) => setTeamSearch(e.target.value)}
                    placeholder={
                      language === "mm" ? "အသင်းနာမည် / alias ရှာရန်" : "Search team or alias"
                    }
                    className={`w-full text-sm rounded-xl pl-9 pr-9 py-2 border focus:outline-none focus:ring-1 focus:ring-emerald-400 ${
                      isLight
                        ? "bg-white border-slate-300 text-slate-900"
                        : "bg-slate-950 border-slate-700 text-slate-100"
                    }`}
                  />
                  {teamSearch && (
                    <button
                      type="button"
                      onClick={() => setTeamSearch("")}
                      title={language === "mm" ? "ရှာဖွေမှု ရှင်းရန်" : "Clear search"}
                      className={`absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg transition ${
                        isLight ? "text-slate-400 hover:bg-slate-100" : "text-slate-500 hover:bg-slate-800"
                      }`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {teamSearch && (
                  <span className={`text-xs font-mono ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {searchHitCount} {language === "mm" ? "ခု တွေ့သည်" : "found"}
                  </span>
                )}

                <div
                  className={`flex items-center rounded-xl border p-1 ${
                    isLight ? "border-slate-300 bg-white" : "border-slate-700 bg-slate-950"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      captureFlip();
                      changeTeamView("list");
                    }}
                    title={language === "mm" ? "စာရင်းပုံစံ" : "List view"}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                      teamViewMode === "list"
                        ? "bg-emerald-500 text-slate-950"
                        : isLight
                        ? "text-slate-600 hover:bg-slate-100"
                        : "text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                    {language === "mm" ? "စာရင်း" : "List"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      captureFlip();
                      changeTeamView("grid");
                    }}
                    title={language === "mm" ? "ဇယားကွက်ပုံစံ" : "Grid view"}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                      teamViewMode === "grid"
                        ? "bg-emerald-500 text-slate-950"
                        : isLight
                        ? "text-slate-600 hover:bg-slate-100"
                        : "text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    {language === "mm" ? "ဇယားကွက်" : "Grid"}
                  </button>
                </div>
              </div>

              {/* ── League picker / breadcrumb ─────────────────────────── */}
              {!activeTeamLeague && teamSearchText && filteredLeagueGroups.length > 0 ? (
                /* A search is running and no league is open: show the hits
                   themselves, grouped per league, so the answer is one screen
                   away instead of "pick a league, possibly the wrong one". */
                <div className="space-y-4">
                  {filteredLeagueGroups.map((group) => (
                    <div
                      key={group.league}
                      className={`border rounded-2xl p-4 space-y-2 shadow-md ${
                        isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`flex items-center gap-2 text-sm font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
                          <Trophy className={`w-4 h-4 ${warnText}`} />
                          {group.league}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTeamLeague(group.league);
                            setTeamNameDraft("");
                          }}
                          className={`flex items-center gap-1 text-xs font-medium transition ${
                            isLight ? "text-emerald-700 hover:text-emerald-900" : "text-emerald-400 hover:text-emerald-300"
                          }`}
                        >
                          {language === "mm" ? "အားလုံး ဖွင့်" : "Open all"}
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
                        {group.teams.map((team, index) => (
                          <TeamRow
                            key={`${team.name}-${index}`}
                            team={team}
                            index={index}
                            league={group.league}
                            isLight={isLight}
                            language={language}
                            view="grid"
                            showLeague={false}
                            onRename={(oldName, nextName) => renameTeamIn(group.league, oldName, nextName)}
                            onAddAlias={(teamName, alias) => addAliasIn(group.league, teamName, alias)}
                            onRemoveAlias={(teamName, alias) => removeAliasIn(group.league, teamName, alias)}
                            onDelete={(teamName) => deleteTeamIn(group.league, teamName)}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : !activeTeamLeague ? (
                <div
                  className={`border rounded-2xl p-4 shadow-md ${
                    teamViewMode === "list" ? "space-y-2" : ""
                  } ${isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"}`}
                >
                  {/* The league list on its own step follows the same List /
                      Grid switch as the teams inside a league, so one control
                      governs the whole page instead of half of it. */}
                  <div
                    className={
                      teamViewMode === "grid"
                        ? "grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2"
                        : "space-y-2"
                    }
                  >
                  {leagueTeams.length === 0 ? (
                    <p className={`text-sm py-8 text-center ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                      {language === "mm"
                        ? "League မရှိသေးပါ။ `Scan မှ ကောက်ယူ` ကို နှိပ်ပါ။"
                        : "No leagues yet. Click Import from scans."}
                    </p>
                  ) : filteredLeagueGroups.length === 0 ? (
                    <p className={`text-sm py-8 text-center ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                      {language === "mm"
                        ? `"${teamSearch}" နှင့် ကိုက်ညီသော အသင်းနာမည် မတွေ့ပါ။`
                        : `No team matches "${teamSearch}".`}
                    </p>
                  ) : (
                    filteredLeagueGroups.map((group) => (
                      <button
                        key={group.league}
                        data-flip={`league:${group.league}`}
                        type="button"
                        onClick={() => {
                          setActiveTeamLeague(group.league);
                          setTeamNameDraft("");
                        }}
                        className={`flip-item flex items-center justify-between text-sm font-medium transition ${
                          teamViewMode === "grid"
                            ? // Tiles: league name over its team count, centred,
                              // so the card is readable on its own.
                              "flex-col items-center justify-center gap-1.5 px-3 py-4 rounded-xl border text-center h-full"
                            : "w-full px-4 py-3 rounded-xl"
                        } ${
                          isLight
                            ? `hover:bg-slate-100 text-slate-800 ${teamViewMode === "grid" ? "border-slate-200" : ""}`
                            : `hover:bg-slate-800/80 text-slate-100 ${teamViewMode === "grid" ? "border-slate-800" : ""}`
                        }`}
                      >
                        <span className={`flex items-center gap-3 ${teamViewMode === "grid" ? "flex-col gap-1.5" : "min-w-0"}`}>
                          <Trophy className={`w-4 h-4 shrink-0 ${warnText}`} />
                          <span className={teamViewMode === "grid" ? "break-words" : "truncate"}>{group.league}</span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          {/* while searching, the badge shows how many of this
                              league's teams matched, not its full roster */}
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-xs font-mono ${
                              isLight ? "bg-slate-200 text-slate-600" : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {teamSearch
                              ? `${group.teams.length}/${
                                  leagueTeams.find((g) => g.league === group.league)?.teams.length ?? 0
                                }`
                              : group.teams.length}
                          </span>
                          {teamViewMode === "list" && <ChevronRight className="w-4 h-4 opacity-50" />}
                        </span>
                      </button>
                    ))
                  )}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* open league header */}
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 border rounded-2xl px-4 py-3 shadow-md ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                    }`}
                  >
                    <div className="flex items-center gap-8.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTeamLeague("");
                          setTeamNameDraft("");
                        }}
                        className={`flex items-center gap-1.5 text-sm font-medium transition ${
                          isLight ? "text-slate-500 hover:text-slate-800" : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        <ChevronLeft className="w-4 h-4" />
                        {language === "mm" ? "League များ" : "Leagues"}
                      </button>
                      <span className={`flex items-center gap-2 text-sm font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
                        <Trophy className={`w-4 h-4 ${warnText}`} />
                        {activeTeamLeague}
                      </span>
                      <span className={`text-xs ${isLight ? "text-slate-400" : "text-slate-500"}`}>
                        {activeTeams().length} {language === "mm" ? "သင်း" : "teams"}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteLeague(activeTeamLeague)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                        isLight
                          ? "text-red-500 hover:bg-red-50"
                          : "text-red-400 hover:bg-red-500/10"
                      }`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {language === "mm" ? "League ဖျက်" : "Delete league"}
                    </button>
                  </div>

                  {/* add a team to this league */}
                  <div
                    className={`border rounded-2xl p-5 space-y-4 shadow-md ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={teamNameDraft}
                        onChange={(e) => setTeamNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddTeamName();
                          }
                        }}
                        placeholder={language === "mm" ? "အသင်းနာမည် အသစ် ရိုက်ထည့်ပါ" : "Add a team name"}
                        className={`flex-1 min-w-[200px] text-sm rounded-lg px-3 py-2 border focus:outline-none focus:ring-1 focus:ring-emerald-400 ${
                          isLight
                            ? "bg-white border-slate-300 text-slate-900"
                            : "bg-slate-950 border-slate-700 text-slate-100"
                        }`}
                      />
                      <button
                        type="button"
                        onClick={handleAddTeamName}
                        className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-bold transition"
                      >
                        <Plus className="w-4 h-4" />
                        {language === "mm" ? "ထည့်" : "Add"}
                      </button>
                    </div>

                    {activeTeams().length === 0 ? (
                      <p className={`text-sm py-6 text-center ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {language === "mm"
                          ? "ဤ League အတွက် အသင်းနာမည် မရှိသေးပါ။"
                          : "No team names in this league yet."}
                      </p>
                    ) : filteredLeagueGroups[0]?.teams.length === 0 ? (
                      <p className={`text-sm py-6 text-center ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {language === "mm"
                          ? `"${teamSearch}" နှင့် ကိုက်ညီသော အသင်းနာမည် မတွေ့ပါ။`
                          : `No team matches "${teamSearch}".`}
                      </p>
                    ) : (
                      // List = one full-width row per team; Grid = tiles, two or
                      // three to a row, so a long roster is scanned by eye
                      // instead of read line by line.
                      <div className={teamViewMode === "grid" ? "grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2" : "space-y-2"}>
                        {filteredLeagueGroups[0].teams.map((team, index) => (
                          <TeamRow
                            key={`${team.name}-${index}`}
                            team={team}
                            index={index}
                            league={activeTeamLeague}
                            isLight={isLight}
                            language={language}
                            view={teamViewMode}
                            showLeague={false}
                            onRename={(oldName, nextName) => renameTeamIn(activeTeamLeague, oldName, nextName)}
                            onAddAlias={(teamName, alias) => addAliasIn(activeTeamLeague, teamName, alias)}
                            onRemoveAlias={(teamName, alias) => removeAliasIn(activeTeamLeague, teamName, alias)}
                            onDelete={(teamName) => deleteTeamIn(activeTeamLeague, teamName)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}


          {activeTab === "settings" && (
            <div className="space-y-6 animate-fadeIn max-w-2xl mx-auto">
              <div>
                <h2 className={`font-bold text-base ${isLight ? "text-slate-900" : "text-white"}`}>
                  {t("settings")}
                </h2>
                <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                  {language === "mm"
                    ? "API Key၊ ဘာသာစကားနှင့် Theme ပြင်ဆင်ရန်"
                    : "Configure API keys, language, and theme"}
                </p>
              </div>

              <div
                className={`border rounded-2xl p-6 space-y-6 shadow-md ${
                  isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                }`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className={`text-sm font-bold flex items-center gap-2 ${goodText}`}>
                      <Key className="w-4 h-4" />
                      AI API Provider & Key
                    </h3>
                    {hasUnsavedApiChanges && (
                      <span className={`text-xs px-2.5 py-0.5 rounded-full font-medium border ${warnChip}`}>
                        {language === "mm" ? "မသိမ်းရသေးပါ" : "Unsaved changes"}
                      </span>
                    )}
                  </div>

                  <div>
                    <label
                      className={`block text-sm font-medium mb-2 ${
                        isLight ? "text-slate-700" : "text-slate-300"
                      }`}
                    >
                      {t("apiProviderLabel")}
                    </label>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setDraftApiProvider("gemini");
                          setTestResult(null);
                        }}
                        className={`p-3.5 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2.5 transition ${
                          draftApiProvider === "gemini"
                            ? isLight ? "bg-emerald-50 border-emerald-400 text-emerald-700" : "bg-emerald-500/15 border-emerald-500 text-emerald-500"
                            : isLight
                            ? "bg-slate-100 border-slate-200 text-slate-700"
                            : "bg-slate-800 border-slate-700 text-slate-300"
                        }`}
                      >
                        <Sparkles className="w-4 h-4" />
                        Google Gemini
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDraftApiProvider("openrouter");
                          setTestResult(null);
                        }}
                        className={`p-3.5 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2.5 transition ${
                          draftApiProvider === "openrouter"
                            ? isLight ? "bg-emerald-50 border-emerald-400 text-emerald-700" : "bg-emerald-500/15 border-emerald-500 text-emerald-500"
                            : isLight
                            ? "bg-slate-100 border-slate-200 text-slate-700"
                            : "bg-slate-800 border-slate-700 text-slate-300"
                        }`}
                      >
                        <Globe className="w-4 h-4" />
                        OpenRouter / Custom
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      className={`block text-sm font-medium mb-1.5 ${
                        isLight ? "text-slate-700" : "text-slate-300"
                      }`}
                    >
                      {t("customApiKeyLabel")} ({draftApiProvider === "openrouter" ? "OpenRouter Key" : "Gemini Key"})
                    </label>
                    <div className="relative">
                      <input
                        type={showApiKey ? "text" : "password"}
                        value={draftApiKey}
                        onChange={(e) => {
                          setDraftApiKey(e.target.value);
                          setTestResult(null);
                        }}
                        placeholder={
                          draftApiProvider === "openrouter"
                            ? "sk-or-... (or leave blank to use server .env)"
                            : "AIza... (or leave blank to use server .env)"
                        }
                        className={`w-full rounded-xl p-3.5 pr-20 text-sm border transition ${
                          isLight
                            ? "bg-slate-50 border-slate-200 text-slate-900"
                            : "bg-slate-950 border-slate-800 text-slate-100 focus:border-emerald-500"
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowApiKey(!showApiKey)}
                        className={`absolute right-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded-lg text-xs font-medium ${
                          isLight
                            ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                            : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                        }`}
                      >
                        {showApiKey ? (language === "mm" ? "ဖျောက်" : "Hide") : language === "mm" ? "ပြ" : "Show"}
                      </button>
                    </div>
                  </div>

                  {draftApiProvider === "openrouter" && (
                    <div className="space-y-4 pt-1">
                      <div>
                        <label
                          className={`block text-sm font-medium mb-1.5 ${
                            isLight ? "text-slate-700" : "text-slate-300"
                          }`}
                        >
                          {language === "mm"
                            ? "OpenRouter / Custom Endpoint URL"
                            : "OpenRouter / Custom Endpoint URL"}
                        </label>
                        <input
                          type="url"
                          value={draftOpenRouterEndpoint}
                          onChange={(e) => {
                            setDraftOpenRouterEndpoint(e.target.value);
                            setTestResult(null);
                          }}
                          placeholder="https://openrouter.ai/api/v1/chat/completions"
                          className={`w-full rounded-xl p-3.5 text-sm border font-mono transition ${
                            isLight
                              ? "bg-slate-50 border-slate-200 text-slate-900"
                              : "bg-slate-950 border-slate-800 text-slate-100 focus:border-emerald-500"
                          }`}
                        />
                        <p className={`mt-1 text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                          {language === "mm"
                            ? "Default: https://openrouter.ai/api/v1/chat/completions (တခြား OpenAI-compatible URL လည်း ထည့်နိုင်သည်)"
                            : "Default: https://openrouter.ai/api/v1/chat/completions (supports OpenAI-compatible endpoints)"}
                        </p>
                      </div>

                      <div>
                        <label
                          className={`block text-sm font-medium mb-1.5 ${
                            isLight ? "text-slate-700" : "text-slate-300"
                          }`}
                        >
                          {language === "mm" ? "Model ID (Vision/OCR Support)" : "Model ID"}
                        </label>
                        <input
                          type="text"
                          value={draftOpenRouterModel}
                          onChange={(e) => {
                            setDraftOpenRouterModel(e.target.value);
                            setTestResult(null);
                          }}
                          placeholder={DEFAULT_OPENROUTER_MODEL}
                          className={`w-full rounded-xl p-3.5 text-sm border font-mono transition ${
                            isLight
                              ? "bg-slate-50 border-slate-200 text-slate-900"
                              : "bg-slate-950 border-slate-800 text-slate-100 focus:border-emerald-500"
                          }`}
                        />
                        <p className={`mt-1 text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                          {language === "mm"
                            ? "ဥပမာ: google/gemini-3.8-flash, openai/gpt-4o-mini, anthropic/claude-3.5-sonnet"
                            : "e.g. google/gemini-3.8-flash, openai/gpt-4o-mini, anthropic/claude-3.5-sonnet"}
                        </p>
                      </div>
                    </div>
                  )}

                  {testResult && (
                    <div
                      className={`text-xs px-3 py-2 rounded-xl border font-medium ${
                        testResult.ok
                          ? goodChip
                          : "bg-red-500/15 text-red-400 border-red-500/30"
                      }`}
                    >
                      {testResult.ok ? "✓ " : "✕ "}
                      {testResult.message}
                    </div>
                  )}

                  {settingsSavedMsg && (
                    <div className={`text-xs px-3 py-2 rounded-xl border font-medium ${goodChip}`}>
                      {settingsSavedMsg}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-3 pt-2">
                    <button
                      type="button"
                      onClick={handleTestConnection}
                      disabled={testLoading}
                      className={`px-4 py-2.5 rounded-xl text-sm font-semibold flex items-center gap-2 transition disabled:opacity-50 disabled:cursor-not-allowed ${
                        isLight
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-300 hover:bg-emerald-100"
                          : isLight ? "bg-emerald-50 text-emerald-700 border border-emerald-300 hover:bg-emerald-100" : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/40 hover:bg-emerald-500/20"
                      }`}
                    >
                      <RefreshCw className={`w-4 h-4 ${testLoading ? "animate-spin" : ""}`} />
                      {testLoading
                        ? language === "mm"
                          ? "စမ်းသပ်နေသည်..."
                          : "Testing..."
                        : language === "mm"
                        ? "ချိတ်ဆက်မှု စမ်းသပ်ရန်"
                        : "Test Connection"}
                    </button>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={handleCancelApiSettings}
                        disabled={!hasUnsavedApiChanges}
                        className={`px-5 py-2.5 rounded-xl text-sm font-semibold transition disabled:opacity-40 disabled:cursor-not-allowed ${
                          isLight
                            ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {language === "mm" ? "Cancel (ပယ်ဖျက်)" : "Cancel"}
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveApiSettings}
                        className="px-6 py-2.5 rounded-xl text-sm font-bold bg-emerald-500 text-slate-950 hover:bg-emerald-400 shadow-md shadow-emerald-500/20 transition cursor-pointer"
                      >
                        {language === "mm" ? "OK (သိမ်းမည်)" : "OK (Save)"}
                      </button>
                    </div>
                  </div>
                </div>

                <hr className={isLight ? "border-slate-200" : "border-slate-800"} />

                <div className="space-y-3">
                  <h3 className={`text-sm font-bold flex items-center gap-2 ${goodText}`}>
                    <Globe className="w-4 h-4" />
                    {t("languageLabel")}
                  </h3>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      onClick={() => saveSettings({ language: "mm" })}
                      className={`p-3.5 rounded-xl border text-sm font-semibold transition ${
                        language === "mm"
                          ? isLight ? "bg-emerald-50 border-emerald-400 text-emerald-700" : "bg-emerald-500/15 border-emerald-500 text-emerald-500"
                          : isLight
                          ? "bg-slate-100 border-slate-200 text-slate-700"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      မြန်မာ (Myanmar)
                    </button>
                    <button
                      onClick={() => saveSettings({ language: "en" })}
                      className={`p-3.5 rounded-xl border text-sm font-semibold transition ${
                        language === "en"
                          ? isLight ? "bg-emerald-50 border-emerald-400 text-emerald-700" : "bg-emerald-500/15 border-emerald-500 text-emerald-500"
                          : isLight
                          ? "bg-slate-100 border-slate-200 text-slate-700"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      English
                    </button>
                  </div>
                </div>

                <hr className={isLight ? "border-slate-200" : "border-slate-800"} />

                <div className="space-y-3">
                  <h3 className={`text-sm font-bold flex items-center gap-2 ${goodText}`}>
                    <Zap className="w-4 h-4" />
                    {t("scanModeLabel")}
                  </h3>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { key: "fast", label: t("scanModeFast") },
                        { key: "balanced", label: t("scanModeBalanced") },
                        { key: "accurate", label: t("scanModeAccurate") },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.key}
                        onClick={() => saveSettings({ scanMode: option.key })}
                        className={`p-3 rounded-xl border text-sm font-semibold transition ${
                          scanMode === option.key
                            ? isLight ? "bg-emerald-50 border-emerald-400 text-emerald-700" : "bg-emerald-500/15 border-emerald-500 text-emerald-500"
                            : isLight
                            ? "bg-slate-100 border-slate-200 text-slate-700"
                            : "bg-slate-800 border-slate-700 text-slate-300"
                        }`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                  <p className={`text-xs leading-relaxed ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {t("scanModeHelp")}
                  </p>
                </div>

                <hr className={isLight ? "border-slate-200" : "border-slate-800"} />

                <div className="space-y-3">
                  <h3 className={`text-sm font-bold flex items-center gap-2 ${goodText}`}>
                    {theme === "dark" ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                    {t("themeLabel")}
                  </h3>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      onClick={() => saveSettings({ theme: "dark" })}
                      className={`p-3.5 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2.5 transition ${
                        theme === "dark"
                          ? isLight ? "bg-emerald-50 border-emerald-400 text-emerald-700" : "bg-emerald-500/15 border-emerald-500 text-emerald-500"
                          : isLight
                          ? "bg-slate-100 border-slate-200 text-slate-700"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      <Moon className="w-4 h-4" />
                      Dark Mode
                    </button>
                    <button
                      onClick={() => saveSettings({ theme: "light" })}
                      className={`p-3.5 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 transition ${
                        theme === "light"
                          ? isLight ? "bg-emerald-50 border-emerald-400 text-emerald-700" : "bg-emerald-500/15 border-emerald-500 text-emerald-500"
                          : isLight
                          ? "bg-slate-100 border-slate-200 text-slate-700"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      <Sun className="w-4 h-4" />
                      Light Mode
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
