// Virtual models tier/main, tier/advisor, tier/worker, tier/subagent and tier/notary: each tries its models in order and
// skips a model (or every model that shares its quota) for a while after it hits a limit, loses its login, or is retired.
// The message that hit the error is sent again to the next model.
// tier/worker and tier/subagent also keep to a budget: the week's Gemini quota on Antigravity, minus what tier/main is on
// track to use. Every open session shows a warning when a tier falls back, and a note when it returns.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { googleGenerativeAIApi, openAICompletionsApi } from "@earendil-works/pi-ai/compat";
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
  paceMs: 30 * 60_000, // /tiers works out how long things last from the use over this long, so it follows agents starting and stopping.
  idleAfterMs: 15 * 60_000, // With no use for this long, nothing is running.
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
const CLAUDE_PLAN_FILE = join(AGENT_DIR, "model-tiers-claude-plan.json");
type Cooldown = { until: number; strikes: number; reason?: string };

const LIMITED = /429|\b402\b|rate.?limit|quota|usage limit|insufficient|billing|depleted|exhausted|overloaded|529|allowance/i;
// Plan allowances (monthly, weekly, 5-hour windows) run out for hours or days, and cover every model in the pool.
const ALLOWANCE = /\b402\b|allowance|quota|usage limit|limit reached|insufficient|billing|credits|depleted|exhausted|out of (tokens|credits)|monthly|weekly|daily limit/i;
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

/** The time something returns: "3:20 AM", "Sun 11 AM", "Jan 12". */
function clock(at: number, now: number) {
  const show = (o: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString(undefined, o);
  if (at - now < 20 * HOUR_MS) return show({ hour: "numeric", minute: "2-digit" });
  return at - now < 6.5 * DAY_MS ? show({ weekday: "short", hour: "numeric" }) : show({ month: "short", day: "numeric" });
}

const backAt = (at: number, now = Date.now()) => `back ${when(at)} (${fromNow(at, now)})`;

const LOGIN = "login expired or missing";
/** Turns a provider error into a short phrase for display. */
export function why(reason = ""): string {
  if (LOGGED_OUT.test(reason)) return LOGIN;
  if (GONE.test(reason)) return "model retired or unknown";
  if (BRIDGE_DOWN.test(reason)) return "not responding";
  if (/monthly/i.test(reason)) return "monthly allowance used up";
  if (/weekly/i.test(reason)) return "weekly allowance used up";
  if (/daily/i.test(reason)) return "daily limit reached";
  if (/\b5[- ]?h(ou)?r?\b|five[- ]hour/i.test(reason)) return "5-hour window used up";
  if (ALLOWANCE.test(reason)) return "quota used up";
  if (/overloaded|\b52[39]\b|\b503\b/i.test(reason)) return "overloaded";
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
  /** What was used between the latest readings. */
  recent?: Step[];
  /** Percent of each limit used per hour, when something last ran. */
  rates?: Rates;
};
type Limits = "fiveHour" | "week" | "claudeFiveHour" | "claudeWeek";
type Step = Record<Limits, number> & { at: number; ms: number; use: Use };
type Rates = Record<Limits, number> & { at: number; main: number; paced: number };
const HOUR_MS = 3_600_000;
const FIVE_HOURS_MS = 5 * HOUR_MS;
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
  const used: Record<Limits, number> = {
    fiveHour: drop(prev?.gemini?.fiveHour, fiveHour),
    week: drop(old, week),
    claudeFiveHour: drop(prev?.claude?.fiveHour, reading.claude?.fiveHour),
    claudeWeek: drop(prev?.claude?.week, reading.claude?.week),
  };
  const recent = (prev?.recent ?? []).filter((x) => now - x.at < PACE.paceMs);
  const ms = now - (prev?.readAt ?? 0);
  // After a longer gap there's no telling when in it the use was.
  if (!changed && ms < PACE.paceMs) recent.push({ ...used, at: now, ms, use });
  const rates = (!changed && Object.values(used).some((x) => x > 0) && ratesFrom(recent, now)) || prev?.rates;
  const next = changed ? addUse(undefined, 0, 0, { main: 0, paced: 0 }, now) : addUse(history, used.week, used.claudeWeek, use, now);
  const forecast = forecastFrom(next, now);
  const { spare, enough } = budgetOf(week, forecast, now);
  const saving = spare <= 0 || (!!prev?.saving && !changed && !newWeek(old, week) && spare < enough);
  const low = fiveHour && fiveHour.left * 100 < PACE.minFiveHourLeft ? fiveHour.resetAt ?? now + PACE.staleAfterMs : 0;
  const holdUntil = Math.max(low, prev?.holdUntil ?? 0);
  return { quota: { triedAt: prev?.triedAt ?? now, readAt: now, ...reading, forecast, saving, recent, ...(rates && { rates }), ...(holdUntil > now && { holdUntil }) }, history: next };
}

/** How fast each limit is being used, in percent an hour. Without a finished request to go by, either side may be the cause. */
function ratesFrom(steps: Step[], now: number): Rates | undefined {
  const sum = (f: (x: Step) => number) => steps.reduce((t, x) => t + f(x), 0);
  const hours = sum((x) => x.ms) / HOUR_MS;
  if (hours < 1 / 20) return undefined;
  const main = sum((x) => x.use.main), paced = sum((x) => x.use.paced);
  const share = (cost: number) => (main + paced > 0 ? cost / (main + paced) : 1);
  const per = (k: Limits) => sum((x) => x[k]) / hours;
  return { at: now, fiveHour: per("fiveHour"), week: per("week"), claudeFiveHour: per("claudeFiveHour"), claudeWeek: per("claudeWeek"), main: share(main), paced: share(paced) };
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

/** Appends to this month's log: pace changes, which model each agent starts on, every switch, and what each API key was charged. */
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

/** Starts a new reading in the background when the last one is old. Only /tiers waits for it. */
function refreshQuota(now = Date.now()): Promise<void> | undefined {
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
  let out = "", err = "", settled = false, finished = () => {};
  const result = new Promise<void>((resolve) => { finished = resolve; });
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  const settle = (done: () => void) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    done();
    finished();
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
  return result;
}

/** What the Claude login's plan has left, as of its last answer: every answer on a plan carries it in its headers. */
type ClaudePlan = { at: number; fiveHour?: Window; week?: Window };
function noteClaudePlan(headers: Record<string, string>, now = Date.now()) {
  const window = (name: string): Window | undefined => {
    const used = parseFloat(headers[`anthropic-ratelimit-unified-${name}-utilization`]);
    const resetAt = Number(headers[`anthropic-ratelimit-unified-${name}-reset`]) * 1000;
    return Number.isFinite(used) ? { left: Math.max(0, 1 - used), ...(resetAt > now && { resetAt }) } : undefined;
  };
  const plan: ClaudePlan = { at: now, fiveHour: window("5h"), week: window("7d") };
  if (plan.fiveHour || plan.week) try { replaceFile(CLAUDE_PLAN_FILE, plan); } catch {}
}
const readClaudePlan = (): ClaudePlan | undefined => {
  try { return JSON.parse(readFileSync(CLAUDE_PLAN_FILE, "utf8")); } catch { return undefined; }
};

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

/** Why a tier left a model, and when it returns, in plain words. */
function explain(s: Status, now: number): string {
  const name = nameOf(s.key);
  const at = (t: number) => `${name} back ${clock(t, now)} (${fromNow(t, now)}).`;
  if (s.state === "held") {
    const q = readQuota();
    if (q?.holdUntil && q.holdUntil > now) return `Gemini 5-hour budget used up. ${at(q.holdUntil)}`;
    const until = paceOf(q, now).until;
    return until ? `Gemini weekly budget used up; the rest is kept for main. ${name} back by ${clock(until, now)}, sooner if main is quiet.`
      : `Google's limits can't be read: ${q?.error}. ${name} back once they can.`;
  }
  if (s.state === "cooling") {
    if (s.note === LOGIN) return `The ${s.key.split("/")[0]} sign-in expired or is missing. ${name} back after a new sign-in.`;
    return `${name} ${s.note}. ${at(s.until!)}`;
  }
  return s.state === "unavailable" ? `${name} is ${s.note}.` : "";
}

/** The warning for tiers that fell back and the note for those that returned since `before`. */
function changes(before: InEffect, now: InEffect): { warning?: string; info?: string } {
  const t = Date.now();
  const fell = new Map<string, string[]>(); // Tiers that fell back for the same reason share it.
  const returned: string[] = [];
  const add = (line: string, reason: string) => fell.set(reason, [...(fell.get(reason) ?? []), line]);
  for (const [id, to] of Object.entries(now)) {
    const from = before[id];
    if (!from || (from.key === to.key && from.out === to.out)) continue;
    if (to.out) {
      // Which one frees up first can change while there's nothing to use; that isn't news.
      if (from.out) continue;
      const back = new Map<string, number>();
      for (const s of to.statuses) if (s.state === "cooling") back.set(nameOf(s.key), Math.min(s.until!, back.get(nameOf(s.key)) ?? Infinity));
      add(`${id} has stopped: no model left.`, [...back].map(([name, until]) => `${name} back ${clock(until, t)}`).join("\n"));
    } else if (from.out || to.index < from.index) returned.push(`${id}: back on ${nameOf(to.key)}`);
    else add(`${id}: ${namePair(from.key, to.key).join(" -> ")}`, explain(to.statuses[from.index], t));
  }
  const warning = [...fell].map(([reason, lines]) => [...lines, reason].filter(Boolean).join("\n")).join("\n\n");
  return { ...(warning && { warning }), ...(returned.length && { info: returned.join("\n") }) };
}

// /tiers output goes into the transcript as a custom entry: it stays on screen and is never sent to the model.
type Segment = [style: string, text: string];
type Report = { title: string; lines: Segment[][] };
const ENTRY = "model-tiers-report";
const pad = (s: string, n: number) => s.padEnd(n);

/** Time left, as rough as the pace behind it: "in 25m", "in 2h 10m", "in 5h", "in 3 days". */
function roughly(ms: number) {
  if (ms < 5 * 60_000) return "now";
  if (ms > 2 * DAY_MS) return `in ${Math.round(ms / DAY_MS)} days`;
  const step = ms < HOUR_MS ? 5 : ms < 4 * HOUR_MS ? 10 : 60;
  return fromNow(Math.round(ms / 60_000 / step) * step * 60_000, 0);
}
const ago = (at: number, now: number) => `${fromNow(2 * now - at, now).slice(3)} ago`;

type Limit = { used: number; stop: number; resetAt: number };
/** A limit as it stands now, in percent used. One that has reset since the reading starts over, as does an unused one. */
const limitOf = (w: Window | undefined, length: number, now: number, stop = 100): Limit | undefined =>
  w && (w.resetAt !== undefined && w.resetAt <= now ? { used: 0, stop, resetAt: now + length } : { used: (1 - w.left) * 100, stop, resetAt: w.resetAt ?? now + length });
/** The percent of the week's Gemini quota at which agents stop, or below which they return once they have. */
function weekStop(q: Quota, now: number) {
  const b = budgetOf(q.gemini!.week!, q.forecast!, now);
  return Math.max(0, 100 - b.main - (q.saving ? b.enough : 0));
}

/** When a tier's model runs out at the current pace. Infinity: not before its limits reset. Undefined: can't tell. */
function endOf(id: string, key: string, now: number): number | undefined {
  const lasts = (l: Limit | undefined, perHour: number, stop = l?.stop ?? 100) => {
    if (!l || perHour <= 0) return Infinity;
    const at = now + (Math.max(0, stop - l.used) / perHour) * HOUR_MS;
    return at < l.resetAt ? at : Infinity;
  };
  if (key.startsWith("anthropic/")) {
    // Used now and then, so its pace is its average since each limit last reset.
    const plan = readClaudePlan();
    const even = (w: Window | undefined, length: number) => {
      const l = limitOf(w, length, now);
      return lasts(l, l ? l.used / Math.max(1, (length - (l.resetAt - now)) / HOUR_MS) : 0);
    };
    return plan && Math.min(even(plan.fiveHour, FIVE_HOURS_MS), even(plan.week, WEEK_MS));
  }
  const pool = poolKey(key);
  if (pool !== GEMINI && pool !== CLAUDE) return key.startsWith("openrouter/") ? Infinity : undefined;
  const q = readQuota();
  const r = q?.rates;
  if (!q?.gemini?.week || !q.forecast || !r) return undefined;
  if (pool === CLAUDE) return Math.min(lasts(limitOf(q.claude?.fiveHour, FIVE_HOURS_MS, now), r.claudeFiveHour), lasts(limitOf(q.claude?.week, WEEK_MS, now), r.claudeWeek));
  const five = limitOf(q.gemini.fiveHour, FIVE_HOURS_MS, now), week = limitOf(q.gemini.week, WEEK_MS, now);
  const agentsStop = 100 - PACE.minFiveHourLeft;
  if (PACED.has(id)) return Math.min(lasts(five, r.fiveHour, agentsStop), lasts(week, r.week * r.paced, weekStop(q, now)));
  // Agents leave the 5-hour limit to main at some point, and from there only main uses it.
  const shared = five ? Math.max(0, agentsStop - five.used) : 0;
  const alone = r.fiveHour * r.main;
  const fiveEnds = !five || alone <= 0 ? Infinity : now + (shared / r.fiveHour + (100 - Math.max(five.used, agentsStop)) / alone) * HOUR_MS;
  // Nobody works around the clock, so past half a day the week is measured by main's average day.
  const soon = lasts(week, r.week * r.main);
  return Math.min(fiveEnds < (five?.resetAt ?? 0) ? fiveEnds : Infinity, soon < now + 12 * HOUR_MS ? soon : lasts(week, q.forecast.mainPerDay / 24));
}

/** One tier's row: what it uses, when that runs out, and what comes then. After a fallback, also when the better model returns. */
function tierRow(id: string, { index, out, statuses, key }: InEffect[string], now: number): Segment[] {
  const name = nameOf(key);
  // With nothing else to use, agents stay on a model past their budget, to the end of its limits.
  const ends = out ? now : endOf(statuses[index].state === "held" ? "main" : id, key, now);
  const free = (s: Status) => (s.state === "cooling" ? s.until! : s.state === "held" ? paceOf(readQuota(), now).until ?? Infinity : now);
  const after = statuses.slice(index + 1).filter((s) => nameOf(s.key) !== name);
  const to = out ? undefined : after.find((s) => s.state !== "unavailable" && free(s) <= (ends ?? Infinity)) ?? after.find((s) => s.state === "unavailable");
  const next = to ? `${nameOf(to.key)}${to.state === "unavailable" ? ` (${to.note})` : ""}` : after.length ? "nothing left" : "";
  const ahead = statuses.filter((s, i) => (s.state === "cooling" || s.state === "held") && (out || (i < index && nameOf(s.key) !== name)));
  const first = ahead.sort((a, b) => free(a) - free(b))[0];
  const q = readQuota();
  const back = !first ? "" : `${nameOf(first.key)} back ${free(first) === Infinity ? "once Google's limits can be read"
    : `${first.state === "held" && !(q?.holdUntil && q.holdUntil > now) ? "by " : ""}${clock(free(first), now)}`}`;
  return [
    ["text", pad(id, 10)],
    out ? ["error", pad("none", 10)] : ["accent", pad(name, 10)],
    [ends !== undefined && ends < now + HOUR_MS ? "warning" : "text", pad(out ? "" : ends === undefined ? "unknown" : ends === Infinity ? "no" : roughly(ends - now), 11)],
    ["text", [!out && next, back].filter(Boolean).join(", ")],
  ];
}

const heading = (name: string, ...columns: string[]): Segment[] => [["text", pad(name, 23)], ["dim", columns.join("")]];
const limitRow = (name: string, l: Limit, stop?: string): Segment[] =>
  [["text", pad(`  ${name}`, 23)], [l.used >= l.stop ? "warning" : "text", pad(percent(l.used), stop ? 6 : 0)], ["text", stop ?? ""]];

/** The Google plan's limits, and where the agents' budget in each ends. */
function googleLines(registry: any, now: number): Segment[][] {
  const q = readQuota();
  const old = q?.readAt && now - q.readAt > 2 * PACE.readEveryMs ? `, ${ago(q.readAt, now)}` : "";
  const lines = [heading(`Google plan${old}`, pad("used", 6), "workers stop at")];
  const { gemini, claude, forecast } = q ?? {};
  if (gemini?.week && forecast) {
    const learning = Math.ceil(PACE.learnDays - forecast.days);
    const five = limitOf(gemini.fiveHour, FIVE_HOURS_MS, now, 100 - PACE.minFiveHourLeft), week = limitOf(gemini.week, WEEK_MS, now, weekStop(q!, now))!;
    if (five) lines.push(limitRow("Gemini 5-hour", five, percent(five.stop)));
    lines.push(limitRow("Gemini week", week, `${percent(week.stop)}${learning > 0 ? `, partly a guess for ${learning} more day${learning > 1 ? "s" : ""}` : ""}`));
    for (const [name, w, length] of [["Opus 5-hour", claude?.fiveHour, FIVE_HOURS_MS], ["Opus week", claude?.week, WEEK_MS]] as const) {
      const l = limitOf(w, length, now);
      if (l) lines.push(limitRow(name, l, percent(l.stop)));
    }
  } else if (!q?.error) lines.push([["dim", "  not read yet"]]);
  if (q?.error) lines.push([["warning", `  Can't be read now: ${q.error}`]]);
  // Pi's own Google sign-in has a monthly allowance that nothing reports.
  const ultra = Object.values(TIERS).flat().map(([key]) => key).find((key) => key.startsWith("google-ai-ultra/"))!;
  const model = registry.find("google-ai-ultra", ultra.split("/")[1]);
  if (model && registry.hasConfiguredAuth?.(model) !== false) {
    const until = coolingUntil(read(), ultra);
    lines.push([["text", pad("  Pi sign-in, month", 23)], ["dim", until > now ? `used up, back ${clock(until, now)}` : "used first, can't be read"]]);
  }
  return lines;
}

/** The Claude login's limits. */
function claudeLines(now: number): Segment[][] {
  const plan = readClaudePlan();
  if (!plan) return [heading("Claude plan", "used"), [["dim", "  not read yet, it comes with the advisor's next answer"]]];
  const rows = [["5-hour", plan.fiveHour, FIVE_HOURS_MS], ["week", plan.week, WEEK_MS]] as const;
  return [
    heading(`Claude plan${now - plan.at > 2 * PACE.readEveryMs ? `, ${ago(plan.at, now)}` : ""}`, "used"),
    ...rows.flatMap(([name, w, length]) => { const l = limitOf(w, length, now); return l ? [limitRow(name, l)] : []; }),
  ];
}

type Spend = { today: number; month: number };
/** What Pi on this machine spent on a key, from this month's log. */
function loggedSpend(provider: string, now: number): Spend {
  const spend = { today: 0, month: 0 };
  let text = "";
  try { text = readFileSync(logFile(new Date(now)), "utf8"); } catch {}
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  for (const line of text.split("\n")) {
    if (!line.includes('"spend"')) continue;
    try {
      const e = JSON.parse(line);
      if (!e.model.startsWith(`${provider}/`)) continue;
      spend.month += e.usd;
      if (Date.parse(e.at) >= midnight) spend.today += e.usd;
    } catch {}
  }
  return spend;
}
/** What OpenRouter says the key was charged, by any program on any machine. Its days and months are UTC. */
async function openRouterSpend(registry: any): Promise<Spend | undefined> {
  try {
    const key = await registry.getApiKeyForProvider("openrouter");
    const answer = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5_000) });
    const { usage_daily: today, usage_monthly: month } = ((await answer.json()) as any).data;
    return typeof today === "number" && typeof month === "number" ? { today, month } : undefined;
  } catch { return undefined; }
}
/** What the API keys were charged. */
function keyLines(registry: any, openRouter: Spend | undefined, now: number): Segment[][] {
  const has = (key: string) => {
    const slash = key.indexOf("/");
    const model = registry.find(key.slice(0, slash), key.slice(slash + 1));
    return !!model && registry.hasConfiguredAuth?.(model) !== false;
  };
  const row = (name: string, s: Spend): Segment[] => [["text", `${pad(`  ${name}`, 23)}${pad(`$${s.today.toFixed(2)}`, 8)}$${s.month.toFixed(2)}`]];
  const lines: Segment[][] = [], notes: string[] = [], local: string[] = [];
  if (has(DEEPSEEK)) {
    lines.push(row("OpenRouter", openRouter ?? loggedSpend("openrouter", now)));
    if (openRouter) notes.push(`OpenRouter's day starts at ${new Date(Date.UTC(2026, 0, 1)).toLocaleTimeString(undefined, { hour: "numeric" })}.`);
    else notes.push("OpenRouter didn't answer."), local.push("OpenRouter");
  }
  if (has(TIERS.notary[0][0])) {
    lines.push(row("Gemini", loggedSpend("google", now)));
    local.push("Gemini");
  }
  if (local.length) notes.push(`${local.join(" and ")} count${local.length > 1 ? "" : "s"} only Pi on this machine.`);
  return lines.length ? [heading("API keys", pad("today", 8), "this month"), ...lines, [["dim", `  ${notes.join(" ")}`]]] : [];
}

/** What each tier uses, how long that lasts and what comes next; then every plan and key they draw on. */
function report(registry: any, openRouter?: Spend): Report {
  const now = Date.now();
  const tiers = inEffect(registry);
  if (!Object.keys(tiers).length) return { title: "Model tiers", lines: [[["dim", "None of the tiers' models are set up on this machine."]]] };
  const google = hasAntigravity(registry);
  const { rates, error } = readQuota() ?? {};
  const blocks: Segment[][][] = [];
  if (google && !rates) blocks.push([[["dim", "No agents have run here yet, so there's no pace to go by."]]]);
  else if (google && now - rates!.at > PACE.idleAfterMs) blocks.push([[["dim", `${error ? "" : "Nothing is running. "}Times are at the pace of your last run, ${ago(rates!.at, now)}.`]]]);
  blocks.push([
    [["text", pad("", 10)], ["dim", `${pad("now", 10)}${pad("runs out", 11)}then`]],
    ...["main", "worker", "subagent", "advisor"].filter((id) => tiers[id]).map((id) => tierRow(id, tiers[id], now)),
  ]);
  if (google) blocks.push(googleLines(registry, now));
  if (tiers.advisor?.statuses.some((s) => s.key.startsWith("anthropic/") && s.state !== "unavailable")) blocks.push(claudeLines(now));
  blocks.push(keyLines(registry, openRouter, now));
  const signIn = Object.entries(read()).filter(([, v]) => v.until > now && LOGGED_OUT.test(v.reason ?? "")).map(([key]) => key.split("/")[0]);
  blocks.push(signIn.map((p): Segment[] => [["warning", `${p} needs a new sign-in.`]]));
  return { title: "Model tiers", lines: blocks.filter((b) => b.length).flatMap((b, i) => (i ? [[], ...b] : b)) };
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

  // Every request on an API key goes through these, background workers' too, so its cost goes in the log here.
  const logged = (stream: any) => {
    stream?.result().then((m: any) => {
      if (m.usage?.cost?.total > 0) log("spend", { model: `${m.provider}/${m.model}`, usd: m.usage.cost.total, input: m.usage.input, cacheRead: m.usage.cacheRead, output: m.usage.output });
    }, () => {});
    return stream;
  };
  const gemini = googleGenerativeAIApi();
  pi.registerProvider("google", {
    api: "google-generative-ai",
    streamSimple: (model: any, context, options) => logged(gemini.streamSimple(model, context, options)),
  });
  // Set here rather than in models.json, which is machine-local. Routing set there wins.
  const completions = openAICompletionsApi();
  pi.registerProvider("openrouter", {
    api: "openai-completions",
    streamSimple: (model: any, context, options) =>
      logged(completions.streamSimple(
        CHEAPEST_HOST.has(model.id)
          ? { ...model, compat: { ...model.compat, openRouterRouting: { sort: "price", ...model.compat?.openRouterRouting } } }
          : model,
        context,
        options,
      )),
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

  pi.on("after_provider_response", (event: any) => noteClaudePlan(event.headers ?? {}));

  // Pi does not retry used-up quotas or lost logins. Record the failure, then reword the error as temporary so pi sends
  // the message again and route() picks the next model.
  pi.on("message_end", (event: any, ctx: any) => {
    const m = event.message;
    if (m?.role !== "assistant") return;
    const key = `${m.provider}/${m.model}`;
    if (poolKey(key) === GEMINI) noteUse(m, ctx?.model?.provider === "tier" && PACED.has(ctx.model.id), ctx?.modelRegistry);
    if (!isTierModel(key)) return;
    const tier = ctx?.model?.provider === "tier" && TIERS[ctx.model.id] ? (ctx.model.id as string) : undefined;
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
    description: "Model tiers: /tiers shows what each tier uses, when it runs out, and what every plan and API key has used, /tiers reset [all|provider|provider/model] ends cooldowns",
    getArgumentCompletions: (prefix: string) => {
      const items = SUBCOMMANDS.filter((s) => s.startsWith(prefix.trim())).map((s) => ({ value: s, label: s }));
      return items.length ? items : null;
    },
    handler: async (args: string, ctx: any) => {
      const [sub, target] = args.trim().split(/\s+/).filter(Boolean);
      // "show" and "current" were views of their own once.
      if (!sub || sub === "show" || sub === "current") {
        const reading = hasAntigravity(ctx.modelRegistry) ? refreshQuota() : undefined;
        if (reading) ctx.ui.notify("Reading your limits...", "info");
        // agy can take a while to start. After that, the last reading will do.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const patience = new Promise<void>((resolve) => { timer = setTimeout(resolve, 10_000); });
        const [openRouter] = await Promise.all([openRouterSpend(ctx.modelRegistry), Promise.race([reading, patience])]);
        clearTimeout(timer);
        pi.appendEntry<Report>(ENTRY, report(ctx.modelRegistry, openRouter));
      }
      else if (sub === "reset") pi.appendEntry<Report>(ENTRY, reset(target));
      else ctx.ui.notify(`Unknown /tiers command "${sub}". Use /tiers, or /tiers reset.`, "warning");
    },
  });
}
