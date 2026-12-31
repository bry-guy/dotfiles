// Virtual models tier/main, tier/advisor, tier/worker, tier/subagent and tier/notary: each tries its models in order and
// skips a model (or every model that shares its quota) for a while after it hits a limit, loses its login, or is retired.
// The message that hit the error is sent again to the next model.
// tier/worker and tier/subagent also keep to a budget: the week's Gemini quota on Antigravity, minus what tier/main is on
// track to use. Every open session shows a warning when a tier falls back, and a note when it returns.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";

type Level = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
type Entry = [model: string, level: Level];
// Each Gemini model by both routes. google-ai-ultra (Pi's own Google sign-in) goes first: its monthly allowance is separate
// from Antigravity's weekly quota.
const google = (id: string, level: Level): Entry[] => [[`google-ai-ultra/${id}`, level], [`antigravity/${id}`, level]];
const DEEPSEEK = "openrouter/deepseek/deepseek-v4.1-flash-1214"; // Its thinking levels are low, high and max.

// To try another model, change its name here.
const TIERS: Record<string, Entry[]> = {
  // The workhorse, never paced. The default for new sessions, at the level set in enabledModels in settings.json##default.
  main: [
    ...google("gemini-4-neon", "high"),
    ["antigravity/claude-opus-5-5", "high"],
  ],
  // The best model there is, used rarely. The only tier on the Claude login. A stand-in says so in its answer.
  advisor: [
    ["anthropic/claude-opus-5-6", "xhigh"],
    ...google("gemini-4-neon", "xhigh"),
  ],
  // Agents that do real work under a lead. Opus 5.5 has a quota of its own that nothing else needs first, so it's used up
  // before Helium, which shares Neon's.
  worker: [
    ["antigravity/claude-opus-5-5", "medium"],
    ...google("gemini-helium", "xhigh"),
    [DEEPSEEK, "max"],
  ],
  // Cheap and fast: searches, fetches, running scripts.
  subagent: [
    ...google("gemini-helium", "medium"),
    [DEEPSEEK, "low"],
  ],
  // Many small background calls. They stay off Antigravity, where each one adds thousands of tokens.
  notary: [
    ["google/gemini-3.5-flash-lite", "minimal"], // The lowest level it has. Paid through GEMINI_API_KEY, not the Ultra quota.
    [DEEPSEEK, "off"],
    ["anthropic/claude-haiku-5-5", "off"],
    ["openai-codex/gpt-6-luna", "off"],
  ],
};

// OpenRouter models sent to the cheapest host first (it still falls back to others). By default OpenRouter also weighs
// speed and reliability, and the hosts' prices for one model differ many times over.
const CHEAPEST_HOST = new Set(["deepseek/deepseek-v4.1-flash-1214"]);

// Tiers whose thinking level can be changed in the session; the others always use the level listed above.
const ADJUSTABLE: Record<string, Level[]> = { main: ["off", "low", "medium", "high", "xhigh"] };

// Tiers that spend only what tier/main leaves over. Everything else on the Gemini quota counts as main's use.
const PACED = new Set(["worker", "subagent"]);
// Percent of the week's Gemini quota, unless it says otherwise. The budget itself comes from use; these only shape it.
const PACE = {
  // Main's forecast is its average day over the last week, or over the last days when those were busier. A week covers
  // weekends and idle nights; the shorter average notices when main picks up.
  historyDays: 7,
  recentDays: 3,
  learnDays: 3, // With less history than this, the missing days count as mainGuess.
  mainGuess: 10,
  dayWorth: [5, 15], // Once the budget is spent, agents return when it's back to what they use in a day, within these.
  workerGuess: 5, // Their day before there's a day of theirs to go by.
  minFiveHourLeft: 20, // Percent of the 5-hour limit. Below it, agents leave the quota to main until that limit resets.
  readEveryMs: 5 * 60_000, // One reading per machine. Each agy start is heavy, so not more often.
  staleAfterMs: 30 * 60_000, // Leave the quota alone when readings fail and the last good one is older than this.
};
// How often an open session looks for a tier that changed models, whichever process caused it.
const WATCH_MS = 3_000;

// Shared by every pi process and subagent on this machine, so one failure moves all of them along.
// Keys are "provider/model" for one model, poolKey() for the models that share a used-up quota, and "provider/*" for a
// lost login.
const AGENT_DIR = join(homedir(), ".pi/agent");
const COOLDOWN_FILE = join(AGENT_DIR, "model-tiers-cooldown.json");
const QUOTA_FILE = join(AGENT_DIR, "model-tiers-quota.json");
const HISTORY_FILE = join(AGENT_DIR, "model-tiers-history.json");
const USE_FILE = join(AGENT_DIR, "model-tiers-use.jsonl"); // Requests since the last reading.
type Cooldown = { until: number; strikes: number; reason?: string };

const LIMITED = /429|rate.?limit|quota|usage limit|insufficient|billing|exhausted|overloaded|529|allowance/i;
// Plan allowances (monthly, weekly, 5-hour windows) run out for hours or days, and cover every model in the pool.
const ALLOWANCE = /allowance|quota|usage limit|limit reached|insufficient|billing|credits|exhausted|out of (tokens|credits)|monthly|weekly|daily limit/i;
// A login that expired or was revoked. It covers the whole provider. Google's errors arrive as JSON with a "code" field,
// and it answers a bad key with a 400.
const LOGGED_OUT = /^\s*40[13]\b|"code":\s*40[13]\b|api.?key.?(not valid|invalid|expired)|authentication|unauthori[sz]ed|oauth|invalid.?(api.?key|grant)|not configured|no api key/i;
// A model that was retired or renamed.
const GONE = /^\s*404\b|"code":\s*404\b|unknown model|model\b.{0,80}(not found|not supported|not available|no longer|deprecated|retired)/i;
// The antigravity bridge failed before the model produced anything.
const BRIDGE_DOWN = /^ACP (stalled|session failed)/i;
// How long to skip a logged-out provider or retired model before checking it again.
const RECHECK_MS = 3_600_000;
// Untried for 1h, then 5h, 24h, 72h, and a week while the provider keeps failing.
const LADDER_HOURS = [1, 5, 24, 72, 168];
// A failure this long after the last lockout ended starts the ladder again.
const STRIKE_MEMORY_MS = 24 * 3_600_000;
const MAX_RESET_MS = 40 * 24 * 3_600_000;

const UNIT_MS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 };

/** Reads a reset time from a provider error: "retry in 6s", "resets in 153h38m14s", "Retry-After: 30", or a date. */
export function parseResetAt(text: string, now = Date.now()): number | undefined {
  const accept = (at: number) => (Number.isFinite(at) && at > now && at - now <= MAX_RESET_MS ? at : undefined);
  const relative = text.match(/(?:retry|try again|resets?|available again|wait)\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*[a-z]+[\s,]*(?:and\s+)?)+)/i);
  if (relative) {
    let total = 0;
    for (const [, n, unit] of relative[1].matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/gi)) {
      const u = unit.toLowerCase();
      const ms = u.startsWith("ms") ? 1 : u.startsWith("mo") ? 0 : UNIT_MS[u[0]];
      if (ms) total += Number(n) * ms;
    }
    if (total > 0) return accept(now + total);
  }
  const after = text.match(/retry[- ]after["':\s]+(\d+)/i);
  if (after) return accept(now + Number(after[1]) * 1_000);
  const iso = text.match(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/);
  if (iso) return accept(Date.parse(iso[0]));
  const phrase = text.match(/(?:resets?|available|until)\s+(?:on|at)\s+([^.;\n()]+)/i);
  if (phrase) return accept(Date.parse(phrase[1].trim()));
  return undefined;
}

const read = (): Record<string, Cooldown> => {
  let raw: Record<string, unknown> = {};
  try { raw = JSON.parse(readFileSync(COOLDOWN_FILE, "utf8")); } catch {}
  const out: Record<string, Cooldown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number") out[k] = { until: v, strikes: 1 };
    else if (v && typeof v === "object" && typeof (v as Cooldown).until === "number") out[k] = v as Cooldown;
  }
  // Older versions locked all of Antigravity when its Gemini quota ran out.
  const old = out["antigravity/*"];
  if (old && ALLOWANCE.test(old.reason ?? "") && !LOGGED_OUT.test(old.reason ?? "")) {
    delete out["antigravity/*"];
    if ((out["antigravity/gemini-*"]?.until ?? 0) < old.until) out["antigravity/gemini-*"] = old;
  }
  return out;
};
/** Replaces a file in one step, so another process never reads half of it. */
const replaceFile = (file: string, data: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1));
  renameSync(tmp, file);
};
const write = (all: Record<string, Cooldown>) => {
  // Drop entries nobody will consult again.
  const now = Date.now();
  for (const [k, v] of Object.entries(all)) if (v.until + STRIKE_MEMORY_MS < now) delete all[k];
  replaceFile(COOLDOWN_FILE, all);
};

const providerKey = (key: string) => `${key.split("/")[0]}/*`;
/** The models that share a quota. Antigravity has two: one for Gemini, one for Claude and GPT. */
const poolKey = (key: string) =>
  key.startsWith("antigravity/") ? `antigravity/${key.startsWith("antigravity/gemini") ? "gemini" : "claude"}-*` : providerKey(key);
const lockKeys = (key: string) => [...new Set([key, poolKey(key), providerKey(key)])];
/** The longest lockout that covers a model, if any. */
const lockOn = (all: Record<string, Cooldown>, key: string): Cooldown | undefined =>
  lockKeys(key).map((k) => all[k]).filter(Boolean).sort((a, b) => b.until - a.until)[0];
const coolingUntil = (all: Record<string, Cooldown>, key: string) => lockOn(all, key)?.until ?? 0;

/** Records a failed request and returns the new lockout, or undefined when the error isn't worth one. */
function recordFailure(key: string, error = "", { anyError = false } = {}): { key: string; until: number; strikes: number } | undefined {
  const broken = LOGGED_OUT.test(error) || GONE.test(error);
  if (!LIMITED.test(error) && !broken && !BRIDGE_DOWN.test(error) && !anyError) return undefined;
  const now = Date.now();
  const all = read();
  // A per-model credit requirement (Claude Fable) says nothing about the provider's other models.
  const allowance = !broken && ALLOWANCE.test(error) && !/credits are required for this model/i.test(error);
  const target = LOGGED_OUT.test(error) ? providerKey(key) : allowance ? poolKey(key) : key;
  const prev = all[target];
  const strikes = prev && prev.until + STRIKE_MEMORY_MS > now ? prev.strikes + 1 : 1;
  const resetAt = parseResetAt(error, now);
  let until: number;
  if (broken) until = now + RECHECK_MS;
  else if (resetAt) until = resetAt + 30_000;
  else if (allowance) until = now + LADDER_HOURS[Math.min(strikes, LADDER_HOURS.length) - 1] * 3_600_000;
  else until = now + (LIMITED.test(error) ? 5 : 2) * 60_000;
  // Another process may already hold a longer lockout; never shorten it.
  if (prev && prev.until > until) until = prev.until;
  all[target] = { until, strikes, reason: error.slice(0, 200) };
  write(all);
  return { key: target, until, strikes };
}

function recordSuccess(key: string) {
  const all = read();
  const locks = lockKeys(key).filter((k) => all[k]);
  if (!locks.length) return;
  for (const k of locks) delete all[k];
  write(all);
}

const keyOf = (m: { provider: string; id: string }) => `${m.provider}/${m.id}`;
/** "Neon", "Opus 5.5" or "DeepSeek" for a key, worked out from the ID so new models need no entry here. */
export function nameOf(key: string): string {
  const id = key.split("/").pop()!;
  const title = (t: string) => t.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join("-");
  const claude = id.match(/^claude-([a-z]+)-(\d+)-(\d+)$/);
  if (claude) return `${title(claude[1])} ${claude[2]}.${claude[3]}`;
  const gemini = id.match(/^gemini-(?:[\d.]+-)?([a-z-]+)$/);
  return gemini ? title(gemini[1]) : /^deepseek/.test(id) ? "DeepSeek" : id;
}
/** Names two models, with their providers when it's one model by two routes. */
const namePair = (a: string, b: string) =>
  nameOf(a) === nameOf(b) ? [a, b].map((k) => `${nameOf(k)} on ${k.split("/")[0]}`) : [nameOf(a), nameOf(b)];
/** Whether the last response called tools and is waiting for this request to bring the results. */
const inToolLoop = (messages: any[] = []) =>
  messages.slice(messages.findLastIndex((m) => m.role === "assistant") + 1).some((m) => m.role === "toolResult");
const isTierModel = (key: string) => Object.values(TIERS).some((t) => t.some(([k]) => k === key));
const percent = (n: number) => `${Math.round(n)}%`;
const when = (at: number) => new Date(at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** "in 3d 4h", "in 2h 5m", "in 12m". */
function fromNow(at: number, now = Date.now()) {
  let m = Math.max(1, Math.round((at - now) / 60_000));
  const d = Math.floor(m / 1440);
  m -= d * 1440;
  const h = Math.floor(m / 60);
  m -= h * 60;
  return `in ${[d && `${d}d`, h && `${h}h`, !d && m && `${m}m`].filter(Boolean).join(" ")}`;
}

const backAt = (at: number, now = Date.now()) => `back ${when(at)} (${fromNow(at, now)})`;

/** Turns a provider error into a short phrase for display. */
export function why(reason = ""): string {
  if (LOGGED_OUT.test(reason)) return "login expired or missing";
  if (GONE.test(reason)) return "model retired or unknown";
  if (BRIDGE_DOWN.test(reason)) return "not responding";
  if (/monthly/i.test(reason)) return "monthly allowance used up";
  if (/weekly/i.test(reason)) return "weekly allowance used up";
  if (/daily/i.test(reason)) return "daily limit reached";
  if (/\b5[- ]?h(ou)?r?\b|five[- ]hour/i.test(reason)) return "5-hour window used up";
  if (ALLOWANCE.test(reason)) return "quota used up";
  if (/overloaded|\b52[39]\b|\b503\b/i.test(reason)) return "provider overloaded";
  if (LIMITED.test(reason)) return "rate limited";
  return "unreachable or erroring";
}

// What Antigravity says is left, read with its own command for scripts. Kept in one file for the whole machine.
type Window = { left: number; resetAt?: number }; // left: 0 to 1.
type Pool = { week?: Window; fiveHour?: Window };
type Quota = {
  triedAt: number;
  readAt?: number;
  error?: string;
  gemini?: Pool;
  claude?: Pool;
  forecast?: Forecast;
  /** Paced tiers are leaving the Gemini quota alone: the budget is spent and hasn't rebuilt yet. */
  saving?: boolean;
  /** Same, until the 5-hour limit resets. */
  holdUntil?: number;
};
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const GEMINI = "antigravity/gemini-*";
const CLAUDE = "antigravity/claude-*";

const readQuota = (): Quota | undefined => {
  try {
    const q = JSON.parse(readFileSync(QUOTA_FILE, "utf8"));
    return typeof q?.triedAt === "number" ? q : undefined;
  } catch { return undefined; }
};

/** Reads the output of `agy usage --json`. */
export function parseUsage(text: string, now = Date.now()): { gemini: Pool & { week: Window }; claude?: Pool } {
  const groups = JSON.parse(text)?.command?.data?.groups;
  const pools: { gemini?: Pool; claude?: Pool } = {};
  for (const group of Array.isArray(groups) ? groups : []) {
    const pool: Pool = {};
    for (const b of group?.buckets ?? []) {
      const window = b?.window === "weekly" ? "week" : b?.window === "5h" ? "fiveHour" : undefined;
      if (!window || typeof b.remaining_fraction !== "number") continue;
      const resetAt = Date.parse(b.reset_time);
      // A limit nobody has used yet can come with a 1970 reset time.
      pool[window] = { left: Math.min(1, Math.max(0, b.remaining_fraction)), ...(resetAt > now && { resetAt }) };
    }
    pools[/gemini/i.test(`${group?.name} ${group?.buckets?.[0]?.id}`) ? "gemini" : "claude"] = pool;
  }
  if (!pools.gemini?.week) throw new Error("no weekly Gemini limit in the answer");
  return pools as { gemini: Pool & { week: Window }; claude?: Pool };
}

// Who used how much. A reading only says what's left, so each drop is split by what the requests in between would cost at
// API prices, which is how Google counts. Use on another machine, or by agy itself, can't be told apart: it counts as main's
// when nothing ran here.
type Use = { main: number; paced: number };
type Hour = Use & { at: number; claude: number };
export type History = {
  since: number;
  /** Percent of each weekly quota used, by the hour. */
  hours: Hour[];
  /** A drop that no finished request explains yet: a long job reports its tokens only at its end. */
  open?: Use & { drop: number; since: number };
};
type Forecast = { mainPerDay: number; pacedPerDay: number; claudePerDay: number; dayWorth: number; days: number };

/** Adds a drop in what's left (in percent) to the history, split between main and the paced tiers. */
export function addUse(history: History | undefined, drop: number, claude: number, use: Use, now: number): History {
  const h: History = history ?? { since: now, hours: [] };
  const hours = h.hours.filter((x) => now - x.at < PACE.historyDays * DAY_MS);
  const at = Math.floor(now / HOUR_MS) * HOUR_MS;
  let hour = hours.at(-1);
  if (hour?.at !== at) hours.push((hour = { at, main: 0, paced: 0, claude: 0 }));
  hour.claude += claude;
  const open = h.open ?? { main: 0, paced: 0, drop: 0, since: now };
  const total = { main: open.main + use.main, paced: open.paced + use.paced, drop: open.drop + drop, since: open.since };
  const cost = total.main + total.paced;
  if (total.drop > 0 && (cost > 0 || now - total.since > HOUR_MS)) {
    const main = cost > 0 ? total.main / cost : 1;
    hour.main += total.drop * main;
    hour.paced += total.drop * (1 - main);
    return { since: h.since, hours };
  }
  return { since: h.since, hours, ...((total.drop > 0 || cost > 0) && { open: total }) };
}

/** What each side uses in a day, from its recent use. */
export function forecastFrom(h: History, now: number): Forecast {
  const days = Math.min(PACE.historyDays, (now - h.since) / DAY_MS);
  const sum = (of: keyof Use | "claude", within = PACE.historyDays * DAY_MS) =>
    h.hours.reduce((t, x) => (now - x.at < within ? t + x[of] : t), 0);
  const missing = Math.max(0, PACE.learnDays - days);
  const mainPerDay = Math.max(
    (sum("main") + missing * PACE.mainGuess) / (days + missing),
    missing ? 0 : sum("main", PACE.recentDays * DAY_MS) / PACE.recentDays,
  );
  // Agents come in bursts, so what they use in a day is averaged over the days they ran.
  const busy = Array.from({ length: PACE.historyDays }, (_, i) =>
    h.hours.reduce((t, x) => (Math.floor((now - x.at) / DAY_MS) === i ? t + x.paced : t), 0)).filter((d) => d > 0.5);
  const typical = busy.length ? busy.reduce((a, b) => a + b) / busy.length : PACE.workerGuess;
  const [least, most] = PACE.dayWorth;
  return { mainPerDay, pacedPerDay: sum("paced", DAY_MS), claudePerDay: sum("claude", DAY_MS), dayWorth: Math.min(most, Math.max(least, typical)), days };
}

/** The agents' budget: what's left, minus what main is on track to use until the reset. In percent of the week's quota. */
export function budgetOf(week: Window, f: Forecast, now: number) {
  const days = Math.max(0, (week.resetAt ?? now + WEEK_MS) - now) / DAY_MS;
  const left = week.left * 100;
  const main = f.mainPerDay * days;
  // Near the reset, whatever is left would only expire, so less is enough to return.
  return { left, main, spare: left - main, enough: Math.max(PACE.dayWorth[0], f.dayWorth * Math.min(1, days)) };
}

/** Turns a new reading into the shared state, deciding once for everyone whether the agents' budget is spent. */
export function nextQuota(prev: Quota | undefined, history: History | undefined, reading: ReturnType<typeof parseUsage>, use: Use, now = Date.now()): { quota: Quota; history: History } {
  const { week, fiveHour } = reading.gemini;
  const old = prev?.gemini?.week;
  const newWeek = (last?: Window, next?: Window) => last?.resetAt !== undefined && (last.resetAt <= now || (next?.resetAt ?? 0) - last.resetAt > DAY_MS);
  const drop = (last?: Window, next?: Window) => (!last || !next ? 0 : Math.max(0, (newWeek(last, next) ? 1 : last.left) - next.left) * 100);
  // More left before the week is over means another plan or a reset by Google. Percent of the old quota say nothing then.
  const changed = !!old && week.left - old.left > 0.03 && (old.resetAt ?? 0) > now;
  const next = changed ? addUse(undefined, 0, 0, { main: 0, paced: 0 }, now) : addUse(history, drop(old, week), drop(prev?.claude?.week, reading.claude?.week), use, now);
  const forecast = forecastFrom(next, now);
  const { spare, enough } = budgetOf(week, forecast, now);
  const saving = spare <= 0 || (!!prev?.saving && !changed && !newWeek(old, week) && spare < enough);
  const low = fiveHour && fiveHour.left * 100 < PACE.minFiveHourLeft ? fiveHour.resetAt ?? now + PACE.staleAfterMs : 0;
  const holdUntil = Math.max(low, prev?.holdUntil ?? 0);
  return { quota: { triedAt: prev?.triedAt ?? now, readAt: now, ...reading, forecast, saving, ...(holdUntil > now && { holdUntil }) }, history: next };
}

type Pace = { hold: boolean; note: string; back?: string; until?: number };
/** Whether paced tiers may use Antigravity's Gemini quota now, why, and when they get it back. */
export function paceOf(q: Quota | undefined, now = Date.now()): Pace {
  // An old reading is still good if the machine was just idle: a new one is on its way with the first request.
  if (q?.error && now - (q.readAt ?? 0) > PACE.staleAfterMs) return { hold: true, note: `quota check failed: ${q.error}`, back: "back when the check works again" };
  const week = q?.gemini?.week;
  if (!q || !week || !q.forecast) return { hold: false, note: "quota not read yet" };
  if (q.holdUntil && q.holdUntil > now) return { hold: true, note: `5-hour limit was under ${PACE.minFiveHourLeft}%`, back: backAt(q.holdUntil, now), until: q.holdUntil };
  if (week.resetAt !== undefined && week.resetAt <= now) return { hold: false, note: "the week just reset" };
  const { left, main, spare } = budgetOf(week, q.forecast, now);
  if (!q.saving) return { hold: false, note: `${percent(spare)} to spend` };
  const until = week.resetAt ?? now + WEEK_MS;
  return { hold: true, note: main >= left ? `main is on track to use all of the ${percent(left)} left` : `main is on track to use ${percent(main)}, and ${percent(left)} is left`, back: `back by ${when(until)}, sooner if main uses less`, until };
}

/** Appends to this month's log: pace changes, which model each agent starts on, every switch, and what OpenRouter charged. */
const logFile = (at: Date) => join(AGENT_DIR, `model-tiers-log-${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}.jsonl`);
function log(event: string, data: Record<string, unknown>) {
  const at = new Date();
  try { appendFileSync(logFile(at), `${JSON.stringify({ at: at.toISOString(), event, ...data })}\n`); } catch {}
}

const readHistory = (): History | undefined => {
  try {
    const h = JSON.parse(readFileSync(HISTORY_FILE, "utf8"));
    return Array.isArray(h?.hours) ? h : undefined;
  } catch { return undefined; }
};
/** Notes what a request on the Gemini quota would cost at API prices; every process adds to the same file. */
function noteUse(m: any, paced: boolean, registry: any) {
  const price = registry?.find("google", m.model)?.cost ?? { input: 3, output: 15, cacheRead: 0.15 };
  const cost = ["input", "output", "cacheRead"].reduce((t, k) => t + (m.usage?.[k] ?? 0) * price[k], 0) / 1e6;
  if (cost > 0) try { appendFileSync(USE_FILE, `${JSON.stringify(paced ? { paced: cost } : { main: cost })}\n`); } catch {}
}
/** Takes what was noted since the last reading. The rename keeps a request that ends meanwhile for the next one. */
function takeUse(): Use {
  const use = { main: 0, paced: 0 };
  const taken = `${USE_FILE}.taken`;
  try {
    renameSync(USE_FILE, taken);
    for (const line of readFileSync(taken, "utf8").split("\n")) {
      try {
        const e = JSON.parse(line);
        use.main += e.main ?? 0;
        use.paced += e.paced ?? 0;
      } catch {}
    }
    rmSync(taken);
  } catch {}
  return use;
}

/** Starts a new reading in the background when the last one is old. The caller never waits for it. */
function refreshQuota(now = Date.now()) {
  const due = () => now - (readQuota()?.triedAt ?? 0) >= PACE.readEveryMs;
  if (!due()) return;
  // Many processes can get here at once; making a directory succeeds for only one of them.
  const lock = `${QUOTA_FILE}.lock`;
  try { if (now - statSync(lock).mtimeMs > 10_000) rmdirSync(lock); } catch {}
  try {
    mkdirSync(AGENT_DIR, { recursive: true });
    mkdirSync(lock);
  } catch { return; }
  try {
    if (!due()) return;
    replaceFile(QUOTA_FILE, { ...readQuota(), triedAt: now });
  } catch { return; } finally { try { rmdirSync(lock); } catch {} }

  const failed = (error: string) => {
    try { replaceFile(QUOTA_FILE, { ...readQuota(), triedAt: now, error: error.replace(/\s+/g, " ").trim().slice(0, 120) }); } catch {}
  };
  // With a Gemini key set, agy reports on the key, which has no plan quota.
  const { GEMINI_API_KEY: _key, ...env } = process.env;
  // Detached, so agy can't talk to the terminal pi is drawing on.
  const child = spawn(process.env.AGY_BIN || "agy", ["usage", "--json"], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "", settled = false;
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  const settle = (done: () => void) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    done();
  };
  const timer = setTimeout(() => settle(() => {
    try { process.kill(-child.pid!, "SIGKILL"); } catch {}
    failed("no answer in 30 seconds");
  }), 30_000);
  child.on("error", (e: NodeJS.ErrnoException) => settle(() => failed(e.code === "ENOENT" ? "agy not found" : e.message)));
  child.on("close", (code) => settle(() => {
    if (code !== 0) return failed(err || out || `agy exited with ${code}`);
    try {
      const at = Date.now();
      const prev = readQuota();
      const { quota: next, history } = nextQuota(prev, readHistory(), parseUsage(out, at), takeUse(), at);
      replaceFile(HISTORY_FILE, history);
      replaceFile(QUOTA_FILE, { ...next, triedAt: now });
      const was = !!prev?.saving || (prev?.holdUntil ?? 0) > at;
      const is = paceOf(next, at);
      if (was !== is.hold) log("pace", { leaveGeminiQuota: is.hold, why: is.note, weekLeft: next.gemini!.week!.left, fiveHourLeft: next.gemini!.fiveHour?.left, forecast: next.forecast });
    } catch (e) { failed(e instanceof SyntaxError ? "agy's answer wasn't JSON" : (e as Error).message); }
  }));
  // Don't keep a finished pi process open for this.
  timer.unref();
  child.unref();
  (child.stdout as any).unref?.();
  (child.stderr as any).unref?.();
}

/** False on work machines, which have no Antigravity. */
const hasAntigravity = (registry: any) => Object.values(TIERS).flat().some(([key]) => {
  const model = key.startsWith("antigravity/") && registry.find("antigravity", key.slice("antigravity/".length));
  return !!model && registry.hasConfiguredAuth?.(model) !== false;
});

type Status = {
  key: string;
  level: Level;
  model?: any;
  /** held: works, but is left alone to save quota. */
  state: "ready" | "held" | "cooling" | "unavailable";
  until?: number;
  note?: string;
  /** "back Sat, Jan 2, 3:40 PM (in 2d 4h)" */
  back?: string;
};

/** Where each model of a tier stands right now, in its fallback order. */
function statusOf(id: string, registry: any, cooldowns = read(), now = Date.now()): Status[] {
  const pace = PACED.has(id) ? paceOf(readQuota(), now) : undefined;
  return TIERS[id].map(([key, level]) => {
    const slash = key.indexOf("/");
    const model = registry.find(key.slice(0, slash), key.slice(slash + 1));
    if (!model) return { key, level, state: "unavailable", note: "not in the model list" };
    if (registry.hasConfiguredAuth?.(model) === false) return { key, level, model, state: "unavailable", note: "not logged in" };
    const lock = lockOn(cooldowns, key);
    if (lock && lock.until > now) return { key, level, model, state: "cooling", until: lock.until, note: why(lock.reason), back: backAt(lock.until, now) };
    if (pace?.hold && poolKey(key) === GEMINI) return { key, level, model, state: "held", note: pace.note, back: pace.back };
    return { key, level, model, state: "ready" };
  });
}

/** The first ready model, else one held back for its quota, else the one that frees up first. */
const pick = (statuses: Status[]) =>
  statuses.find((s) => s.state === "ready")
  ?? statuses.find((s) => s.state === "held")
  ?? statuses.filter((s) => s.state === "cooling").sort((a, b) => a.until! - b.until!)[0];

/** What each tier uses now, to notice when that changes. Leaves out notary, whose calls nobody waits for. */
type InEffect = Record<string, { index: number; key: string; out: boolean; statuses: Status[] }>;
function inEffect(registry: any): InEffect {
  const now: InEffect = {};
  for (const id of Object.keys(TIERS)) {
    const statuses = id === "notary" ? [] : statusOf(id, registry);
    const chosen = pick(statuses);
    if (chosen) now[id] = { index: statuses.indexOf(chosen), key: chosen.key, out: chosen.state === "cooling", statuses };
  }
  return now;
}

/** The warning for tiers that fell back and the note for those that returned since `before`. */
function changes(before: InEffect, now: InEffect): { warning?: string; info?: string } {
  const fell: string[] = [], returned: string[] = [];
  for (const [id, to] of Object.entries(now)) {
    const from = before[id];
    if (!from || (from.key === to.key && from.out === to.out)) continue;
    const old = to.statuses[from.index];
    const reason = [old?.note, old?.back].filter(Boolean).join(", ");
    if (to.out) {
      // Which one frees up first can change while there's nothing to use; that isn't news.
      if (!from.out) fell.push(`tier/${id} has no model left. ${to.statuses.filter((s) => s.state === "cooling").map((s) => `${nameOf(s.key)}: ${s.note}, ${s.back}`).join("; ")}.`);
    } else if (from.out || to.index < from.index) returned.push(`tier/${id} is back on ${nameOf(to.key)}.`);
    else {
      const [was, is] = namePair(from.key, to.key);
      fell.push(`tier/${id} moved from ${was} to ${is}${reason ? `: ${reason}` : ""}.`);
    }
  }
  return { ...(fell.length && { warning: fell.join("\n") }), ...(returned.length && { info: returned.join("\n") }) };
}

// /tiers output goes into the transcript as a custom entry: it stays on screen and is never sent to the model.
type Segment = [style: string, text: string];
type Report = { title: string; lines: Segment[][] };
const ENTRY = "model-tiers-report";
const pad = (s: string, n: number) => s.padEnd(n);

/** A day or an hour, as rough as the forecast behind it: "4 PM", "Sat", "Jan 12". */
function roughly(at: number, now: number) {
  const show = (o: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString(undefined, o);
  return at - now < 20 * HOUR_MS ? show({ hour: "numeric" }) : at - now < 6.5 * DAY_MS ? show({ weekday: "short" }) : show({ month: "short", day: "numeric" });
}

/** The agents' budget in plain words: how much, and why. */
function budgetLines(now: number): Segment[][] {
  const q = readQuota();
  const pace = paceOf(q, now);
  const week = q?.gemini?.week;
  const lines: Segment[][] = [];
  if (q?.error) lines.push([["warning", `The quota check is failing: ${q.error}.`]]);
  if (!week || !q?.forecast) return [...lines, [["text", q?.error ? "Workers are off the Gemini quota until it works." : "The quota hasn't been read yet."]]];
  const b = budgetOf(week, q.forecast, now);
  const reset = week.resetAt === undefined ? "the reset" : new Date(week.resetAt).toLocaleString(undefined, { weekday: "short", hour: "numeric" });
  const left = Math.round(b.left), main = Math.round(b.main);
  if (pace.hold && q.error) lines.push([["warning", `Workers are off the Gemini quota until it works. The last reading is ${fromNow(2 * now - q.readAt!, now).slice(3)} old:`]]);
  else if (pace.hold && q.holdUntil && q.holdUntil > now) lines.push([["warning", `Workers are off the Gemini quota until the 5-hour limit resets at ${new Date(q.holdUntil).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}.`]]);
  else if (pace.hold) lines.push([["warning", "Workers are off this week's Gemini quota, to save it for main."]]);
  else lines.push([["success", `Workers can spend about ${Math.max(0, left - main)}% of this week's Gemini quota.`]]);
  lines.push([["text", `${left}% is left until ${reset}, and main is on track to use ${main >= left ? "all of it" : `${main}%`}.`]]);
  if (q.forecast.days < PACE.learnDays) {
    lines.push([["dim", `Main's share is partly a guess until Pi has watched it for ${PACE.learnDays} days (${q.forecast.days < 1 ? "less than one" : Math.floor(q.forecast.days)} so far).`]]);
  }
  if (q.saving && b.spare > 0) lines.push([["text", `Workers return at ${Math.max(1, Math.round(b.enough))}% to spare; it's ${Math.max(0, left - main)}% now.`]]);
  return lines;
}
/** What the paced tiers use instead of the Gemini quota. */
const standIn = () => nameOf(TIERS[[...PACED][0]].at(-1)![0]);

/** What a tier changes to next, and roughly when. */
function nextFor(id: string, { index, out, statuses }: InEffect[string], now: number): string {
  const q = readQuota();
  const current = statuses[index];
  const name = nameOf(current.key);
  // Whatever comes back first of the models ahead of it (or of all, when nothing is left)...
  const back = statuses.filter((s, i) => (out ? s.state === "cooling" : i < index && nameOf(s.key) !== name))
    .flatMap((s) => (s.state === "cooling" ? [{ s, at: s.until! }] : s.state === "held" ? [{ s, at: paceOf(q, now).until ?? Infinity }] : []))
    .sort((a, b) => a.at - b.at)[0];
  // ...or the current one's quota runs out, at the rate of the last day (main's at its forecast, since agents stop for it).
  const f = q?.forecast;
  const pool = poolKey(current.key);
  const week = pool === GEMINI ? q?.gemini?.week : pool === CLAUDE ? q?.claude?.week : undefined;
  let ends = Infinity;
  if (week && f) {
    const b = budgetOf(week, f, now);
    const [amount, perDay] = pool === CLAUDE ? [b.left, f.claudePerDay] : PACED.has(id) ? [b.spare, f.pacedPerDay] : [b.left, f.mainPerDay];
    if (perDay > 0) ends = now + (Math.max(0, amount) / perDay) * DAY_MS;
    if (ends > (week.resetAt ?? now + WEEK_MS)) ends = Infinity;
  }
  if (back && back.at <= ends) {
    const by = back.s.state === "held" && q?.saving && !(q.holdUntil && q.holdUntil > now) ? "by " : "~";
    return `${nameOf(back.s.key)}${back.at < Infinity ? ` ${by}${roughly(back.at, now)}` : ""}`;
  }
  const after = statuses.slice(index + 1).filter((s) => nameOf(s.key) !== name);
  const to = after.find((s) => s.state === "ready" || (s.state === "held" && (paceOf(q, now).until ?? Infinity) < ends)) ?? after.find((s) => s.state === "held") ?? after[0];
  if (!to) return "";
  if (to.state === "unavailable") return `${nameOf(to.key)} (${to.note})`;
  return `${nameOf(to.key)}${ends < Infinity ? ` ~${roughly(ends, now)}` : ""}`;
}

/** What OpenRouter charged this month, per tier. */
function spendLine(now: number): Segment[][] {
  const spent: Record<string, number> = {};
  let text = "";
  try { text = readFileSync(logFile(new Date(now)), "utf8"); } catch {}
  for (const line of text.split("\n")) {
    if (!line.includes('"spend"')) continue;
    try {
      const e = JSON.parse(line);
      spent[e.tier] = (spent[e.tier] ?? 0) + e.usd;
    } catch {}
  }
  const total = Object.values(spent).reduce((a, b) => a + b, 0);
  const dollars = (n: number) => `$${n.toFixed(2)}`;
  return total ? [[["text", `${standIn()} cost ${dollars(total)} this month on this machine`], ["dim", ` (${Object.entries(spent).map(([tier, usd]) => `${tier} ${dollars(usd)}`).join(", ")})`]]] : [];
}

/** The agents' budget, then what each tier uses now and changes to next. */
function report(registry: any): Report {
  const now = Date.now();
  const lines: Segment[][] = hasAntigravity(registry) ? [...budgetLines(now), []] : [];
  const tiers = Object.entries(inEffect(registry));
  if (!tiers.length) return { title: "Model tiers", lines: [[["dim", "None of the tiers' models are set up on this machine."]]] };
  const row = (id: string, current: Segment, next: string): Segment[] => [["text", pad(id, 11)], [current[0], pad(current[1], 11)], ["dim", next]];
  lines.push(row("", ["dim", "now"], "next"));
  for (const [id, tier] of tiers) lines.push(row(id, tier.out ? ["error", "none left"] : ["accent", nameOf(tier.key)], nextFor(id, tier, now)));
  const signIn = Object.entries(read()).filter(([, v]) => v.until > now && LOGGED_OUT.test(v.reason ?? "")).map(([key]) => key.split("/")[0]);
  const extra: Segment[][] = [...signIn.map((p): Segment[] => [["warning", `${p} needs a new sign-in.`]]), ...spendLine(now)];
  if (extra.length) lines.push([], ...extra);
  return { title: "Model tiers", lines };
}

function reset(target = "all"): Report {
  const all = read();
  const now = Date.now();
  const hit = Object.keys(all).filter((k) => target === "all" || k === target || k.startsWith(`${target}/`));
  const cleared = hit.filter((k) => all[k].until > now);
  for (const k of hit) delete all[k];
  write(all);
  return {
    title: "Model tiers reset",
    lines: cleared.length
      ? [[["text", `Cleared ${cleared.length} cooldown${cleared.length > 1 ? "s" : ""}: `], ["accent", cleared.join(", ")]], [["dim", "Strike counts reset too, so the next lockout starts at the short end of the ladder."]]]
      : [[["dim", target === "all" ? "Nothing was cooling down." : `Nothing matching ${target} was cooling down.`]]],
  };
}

// Background workers (observational memory, pi-summarize) call models outside the agent loop, so their
// failures never reach route() or message_end. They report here instead; see Symbol.for("pi.model-cooldown").
const HOOK = Symbol.for("pi.model-cooldown");

export default function (pi: ExtensionAPI) {
  Reflect.set(globalThis, HOOK, {
    reportFailure: (provider: string, model: string, errorMessage?: string) => {
      const key = `${provider}/${model}`;
      if (isTierModel(key)) recordFailure(key, errorMessage ?? "");
    },
    reportSuccess: (provider: string, model: string) => recordSuccess(`${provider}/${model}`),
    isCooling: (provider: string, model: string) => coolingUntil(read(), `${provider}/${model}`) > Date.now(),
  });

  // Set here rather than in models.json, which is machine-local. Routing set there wins.
  const completions = openAICompletionsApi();
  pi.registerProvider("openrouter", {
    api: "openai-completions",
    streamSimple: (model: any, context, options) =>
      completions.streamSimple(
        CHEAPEST_HOST.has(model.id)
          ? { ...model, compat: { ...model.compat, openRouterRouting: { sort: "price", ...model.compat?.openRouterRouting } } }
          : model,
        context,
        options,
      ),
  });

  for (const id of Object.keys(TIERS)) {
    pi.registerVirtualModel({
      provider: "tier",
      id,
      name: `tier ${id}`,
      contextWindow: id === "main" ? 1_000_000 : 272_000,
      ...(ADJUSTABLE[id] && { thinkingLevels: ADJUSTABLE[id] }),
      route(request: any, ctx: any) {
        // message_end has usually recorded this failure already; recording it twice would double the lockout.
        if (request.reason === "retry" && request.failed && coolingUntil(read(), keyOf(request.failed.model)) <= Date.now()) {
          recordFailure(keyOf(request.failed.model), request.failed.message?.errorMessage ?? "", { anyError: true });
        }
        const statuses = statusOf(id, ctx.modelRegistry);
        const chosen = pick(statuses);
        if (!chosen) throw new Error(`tier/${id}: none of its models are available`);
        if (id !== "notary" && hasAntigravity(ctx.modelRegistry)) refreshQuota();
        const last = request.previous && keyOf(request.previous.model);
        const current = statuses.find((s) => s.key === last && s.state !== "unavailable");
        let use = chosen;
        if (current && request.reason !== "retry") {
          // An Antigravity model waits inside its own turn for its tool results. Sending them to another model would leave
          // two models working at once, so it finishes, or fails, first.
          if (last!.startsWith("antigravity/") && inToolLoop(request.messages)) use = current;
          // Other tool follow-ups stay on the model that answered, which keeps its prompt cache. Paced tiers move at once.
          else if (request.reason === "continuation" && !PACED.has(id) && current.state === "ready") use = current;
        }
        const route = { model: use.model, thinkingLevel: ADJUSTABLE[id] ? request.thinkingLevel : use.level };
        const before = request.state?.key;
        if (request.reason === "direct" || before === use.key) return route;
        // Why it isn't on the model before; for a new agent, on the one ahead of it in the order.
        const reason = before ? statuses.find((s) => s.key === before)?.note
          : statuses.slice(0, statuses.indexOf(use)).findLast((s) => s.state !== "unavailable")?.note;
        if (id !== "notary") log(before ? "switch" : "start", { tier: id, ...(before && { from: before }), model: use.key, ...(reason && { reason }) });
        return { ...route, state: { key: use.key } };
      },
    } as any);
  }

  // Each open session watches the shared files itself, so a fallback shows in all of them, whichever process hit it.
  // Subagents have no screen; theirs shows in the session that started them. notify() never reaches the model.
  let shown: InEffect | undefined;
  let watch: ReturnType<typeof setInterval> | undefined;
  const announce = (ctx: any) => {
    if (!shown || !ctx?.hasUI) return;
    const now = inEffect(ctx.modelRegistry);
    const { warning, info } = changes(shown, now);
    shown = now;
    if (warning) ctx.ui.notify(warning, "warning");
    if (info) ctx.ui.notify(info, "info");
  };
  pi.on("session_start", (_event: any, ctx: any) => {
    clearInterval(watch);
    if (!ctx.hasUI) return;
    shown = inEffect(ctx.modelRegistry);
    watch = setInterval(() => announce(ctx), WATCH_MS);
    watch.unref();
  });
  pi.on("session_shutdown", () => clearInterval(watch));

  // Pi does not retry used-up quotas or lost logins. Record the failure, then reword the error as temporary so pi sends
  // the message again and route() picks the next model.
  pi.on("message_end", (event: any, ctx: any) => {
    const m = event.message;
    if (m?.role !== "assistant") return;
    const key = `${m.provider}/${m.model}`;
    if (poolKey(key) === GEMINI) noteUse(m, ctx?.model?.provider === "tier" && PACED.has(ctx.model.id), ctx?.modelRegistry);
    if (!isTierModel(key)) return;
    const tier = ctx?.model?.provider === "tier" && TIERS[ctx.model.id] ? (ctx.model.id as string) : undefined;
    if (tier && m.provider === "openrouter" && m.usage?.cost?.total > 0) {
      log("spend", { tier, model: key, usd: m.usage.cost.total, input: m.usage.input, cacheRead: m.usage.cacheRead, output: m.usage.output });
    }
    if (m.stopReason !== "error") {
      if (m.stopReason !== "aborted") recordSuccess(key);
      // The advisor's answer says when a stand-in gave it, so whoever reads it knows how much weight it carries.
      const [[first]] = TIERS.advisor;
      if (tier !== "advisor" || key === first || m.stopReason === "aborted" || m.content?.some((c: any) => c.type === "toolCall")) return;
      const reason = statusOf(tier, ctx.modelRegistry)[0].note;
      const text = `(This advice is from ${m.model}, standing in for ${first.split("/").pop()}${reason ? `: ${reason}` : ""}.)`;
      return { message: { ...m, content: [...m.content, { type: "text", text: `\n\n${text}` }] } };
    }
    const lockout = recordFailure(key, m.errorMessage ?? "");
    announce(ctx);
    if (!lockout || !tier) return;
    const statuses = statusOf(tier, ctx.modelRegistry);
    const next = pick(statuses);
    if (!next) return;
    if (next.state !== "cooling") {
      if (next.key === key) return;
      return { message: { ...m, errorMessage: `${key}: ${why(m.errorMessage)}. Provider temporarily unavailable; trying ${next.key}.` } };
    }
    // Nothing left to try. Short waits are left to pi's own retries; otherwise say when each model is back.
    if (next.until! - Date.now() < 10 * 60_000) return;
    const back = statuses.filter((s) => s.state === "cooling").map((s) => `${s.key}: ${s.note}, ${s.back}.`);
    return { message: { ...m, errorMessage: [`tier/${tier} has no model left to use.`, ...back, "If your plan has changed since, /tiers reset antigravity clears this."].join("\n") } };
  });

  pi.registerEntryRenderer<Report>(ENTRY, (entry, _options, theme) => {
    const report = entry.data ?? { title: "Model tiers", lines: [] };
    const paint = ([style, text]: Segment) => (style === "text" ? text : theme.fg(style as any, text));
    const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
    box.addChild(new Text(theme.bold(report.title), 0, 0));
    for (const line of report.lines) box.addChild(new Text(line.map(paint).join(""), 0, 0));
    return box;
  });

  const SUBCOMMANDS = ["reset"];
  pi.registerCommand("tiers", {
    description: "Model tiers: /tiers shows the workers' budget and what each tier uses now and next, /tiers reset [all|provider|provider/model] ends cooldowns",
    getArgumentCompletions: (prefix: string) => {
      const items = SUBCOMMANDS.filter((s) => s.startsWith(prefix.trim())).map((s) => ({ value: s, label: s }));
      return items.length ? items : null;
    },
    handler: async (args: string, ctx: any) => {
      const [sub, target] = args.trim().split(/\s+/).filter(Boolean);
      if (hasAntigravity(ctx.modelRegistry)) refreshQuota();
      // "show" and "current" were views of their own once.
      if (!sub || sub === "show" || sub === "current") pi.appendEntry<Report>(ENTRY, report(ctx.modelRegistry));
      else if (sub === "reset") pi.appendEntry<Report>(ENTRY, reset(target));
      else ctx.ui.notify(`Unknown /tiers command "${sub}". Use /tiers, or /tiers reset.`, "warning");
    },
  });
}
