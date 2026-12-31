// Virtual models tier/main, tier/advisor, tier/worker, tier/subagent and tier/notary: each tries its models in order and
// skips a model (or every model that shares its quota) for a while after it hits a limit, loses its login, or is retired.
// The message that hit the error is sent again to the next model.
// tier/worker and tier/subagent also pace themselves: they leave Antigravity's Gemini quota to tier/main while it's being
// used up too fast. Every open session shows a warning when a tier falls back, and a note when it returns.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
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

// Tiers held to the pace below.
const PACED = new Set(["worker", "subagent"]);
// Starting guesses; tune them against the log (model-tiers-log-<month>.jsonl). Points are percent of the week's quota.
const PACE = {
  weeklyTarget: 85, // Use this much of the week's Gemini quota by the time it resets.
  stopOver: 10, // Leave it once use is this far ahead of an even pace to the target...
  resumeUnder: 5, // ...and return once it's this far behind. The gap keeps agents from flipping back and forth.
  minFiveHourLeft: 20, // Below this much of the 5-hour limit, leave it until that limit resets.
  readEveryMs: 5 * 60_000, // One reading per machine. Each agy start is heavy, so not more often.
  staleAfterMs: 30 * 60_000, // Leave it when readings fail and the last good one is older than this.
};
// How often an open session looks for a tier that changed models, whichever process caused it.
const WATCH_MS = 3_000;

// Shared by every pi process and subagent on this machine, so one failure moves all of them along.
// Keys are "provider/model" for one model, poolKey() for the models that share a used-up quota, and "provider/*" for a
// lost login.
const AGENT_DIR = join(homedir(), ".pi/agent");
const COOLDOWN_FILE = join(AGENT_DIR, "model-tiers-cooldown.json");
const QUOTA_FILE = join(AGENT_DIR, "model-tiers-quota.json");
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
  /** Paced tiers are leaving the Gemini quota alone: over pace, and not back under it yet. */
  saving?: boolean;
  /** Same, until the 5-hour limit resets. */
  holdUntil?: number;
};
const WEEK_MS = 7 * 24 * 3_600_000;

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

/** Points used ahead of (+) or behind (-) an even pace to the weekly target. */
export function overPace(week: Window, now = Date.now()): number {
  const start = week.resetAt === undefined ? now : week.resetAt - WEEK_MS;
  return (1 - week.left) * 100 - Math.min(1, Math.max(0, now - start) / WEEK_MS) * PACE.weeklyTarget;
}

/** Turns a new reading into the shared state, deciding once for everyone whether to leave the Gemini quota alone. */
export function nextQuota(prev: Quota | undefined, reading: ReturnType<typeof parseUsage>, now = Date.now()): Quota {
  const { week, fiveHour } = reading.gemini;
  const over = overPace(week, now);
  const before = prev?.gemini?.week?.resetAt;
  const newWeek = week.left > 0.99 || (before !== undefined && (before <= now || (week.resetAt ?? 0) - before > 24 * 3_600_000));
  const saving = over >= PACE.stopOver || (!!prev?.saving && !newWeek && over > -PACE.resumeUnder);
  const low = fiveHour && fiveHour.left * 100 < PACE.minFiveHourLeft ? fiveHour.resetAt ?? now + PACE.staleAfterMs : 0;
  const holdUntil = Math.max(low, prev?.holdUntil ?? 0);
  return { triedAt: prev?.triedAt ?? now, readAt: now, ...reading, saving, ...(holdUntil > now && { holdUntil }) };
}

const points = (n: number) => `${Math.abs(Math.round(n))} point${Math.abs(Math.round(n)) === 1 ? "" : "s"}`;
type Pace = { hold: boolean; note: string; back?: string };
/** Whether paced tiers may use Antigravity's Gemini quota now, why, and when they get it back. */
export function paceOf(q: Quota | undefined, now = Date.now()): Pace {
  // An old reading is still good if the machine was just idle: a new one is on its way with the first request.
  if (q?.error && now - (q.readAt ?? 0) > PACE.staleAfterMs) return { hold: true, note: `quota check failed: ${q.error}`, back: "back when the check works again" };
  const week = q?.gemini?.week;
  if (!q || !week) return { hold: false, note: "quota not read yet" };
  if (q.holdUntil && q.holdUntil > now) return { hold: true, note: `5-hour limit was under ${PACE.minFiveHourLeft}%`, back: backAt(q.holdUntil, now) };
  if (week.resetAt !== undefined && week.resetAt <= now) return { hold: false, note: "the week just reset" };
  const over = overPace(week, now);
  const note = Math.round(over) === 0 ? "on pace" : `${points(over)} ${over > 0 ? "over" : "under"} pace`;
  if (!q.saving) return { hold: false, note };
  const earliest = now + ((over + PACE.resumeUnder) / PACE.weeklyTarget) * WEEK_MS;
  return { hold: true, note, back: `${backAt(Math.min(earliest, week.resetAt ?? Infinity), now)} at the earliest` };
}

/** Appends to this month's log: pace changes, which model each agent starts on, every switch, and what OpenRouter charged. */
const logFile = (at: Date) => join(AGENT_DIR, `model-tiers-log-${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}.jsonl`);
function log(event: string, data: Record<string, unknown>) {
  const at = new Date();
  try { appendFileSync(logFile(at), `${JSON.stringify({ at: at.toISOString(), event, ...data })}\n`); } catch {}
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
      const next = nextQuota(prev, parseUsage(out, at), at);
      replaceFile(QUOTA_FILE, { ...next, triedAt: now });
      const was = !!prev?.saving || (prev?.holdUntil ?? 0) > at;
      const is = paceOf(next, at);
      if (was !== is.hold) log("pace", { leaveGeminiQuota: is.hold, why: is.note, weekLeft: next.gemini!.week!.left, fiveHourLeft: next.gemini!.fiveHour?.left });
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
    if (pace?.hold && poolKey(key) === "antigravity/gemini-*") return { key, level, model, state: "held", note: pace.note, back: pace.back };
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

/** Names of agents and settings that route through each tier, e.g. { subagent: ["Explore", "general-purpose"] }. */
function tierUsers(): Record<string, string[]> {
  const users: Record<string, string[]> = {};
  const add = (tier: string, who: string) => (users[tier] ??= []).includes(who) || users[tier].push(who);
  const agentsDir = join(homedir(), ".pi/agent/agents");
  try {
    for (const file of readdirSync(agentsDir)) {
      if (!file.endsWith(".md") || file.includes("##")) continue;
      const tier = readFileSync(join(agentsDir, file), "utf8").match(/^model:\s*tier\/(\w+)/m)?.[1];
      if (tier) add(tier, file.slice(0, -3));
    }
  } catch {}
  try {
    const walk = (v: any, top: string) => {
      if (typeof v === "string") v.startsWith("tier/") && add(v.slice(5), top);
      else if (v && typeof v === "object") {
        if (v.provider === "tier" && typeof v.id === "string") add(v.id, top);
        for (const child of Object.values(v)) walk(child, top);
      }
    };
    const settings = JSON.parse(readFileSync(join(homedir(), ".pi/agent/settings.json"), "utf8"));
    for (const [top, v] of Object.entries(settings)) if (top !== "enabledModels") walk(v, top);
    const first = settings.enabledModels?.[0];
    if (typeof first === "string" && first.startsWith("tier/")) add(first.slice(5).split(":")[0], "new sessions");
  } catch {}
  return users;
}

// /tiers output goes into the transcript as a custom entry: it stays on screen and is never sent to the model.
type Segment = [style: string, text: string];
type Report = { title: string; lines: Segment[][] };
const ENTRY = "model-tiers-report";
const MARK: Record<Status["state"], Segment> = { ready: ["success", "✓"], held: ["warning", "◇"], cooling: ["warning", "⏸"], unavailable: ["error", "✗"] };
const pad = (s: string, n: number) => s.padEnd(n);

const row = (label: string, ...rest: Segment[]): Segment[] => [["text", pad(label, 13)], ...rest];
const percent = (n: number) => `${Math.round(n)}%`;

/** Where the quota stands and what crosses each threshold. */
function quotaLines(now: number): Segment[][] {
  const q = readQuota();
  const pace = paceOf(q, now);
  const week = q?.gemini?.week;
  const lines: Segment[][] = [];
  if (q?.error) lines.push(row("Quota check", ["warning", `failed: ${q.error}`]));
  if (!week) return [...lines, row("Quota", ["warning", "no reading yet"])];
  // What paced tiers use on the Gemini quota, and what they move to.
  const [paced] = [...PACED].map((id) => TIERS[id]);
  const at = paced.findIndex(([key]) => poolKey(key) === "antigravity/gemini-*");
  const [usual, other] = [paced[at], paced[at + 1]].map(([key]) => nameOf(key));

  const over = overPace(week, now);
  const used = (1 - week.left) * 100;
  const where = Math.round(over) === 0 ? "On pace" : `${Math.abs(Math.round(over))} ${over > 0 ? "over" : "under"}`;
  lines.push(row("Gemini week", ["text", `${percent(used)} used, ${percent(used - over)} is on pace`]));
  lines.push(row("", q!.saving ? ["warning", `${where}: ${other} until ${PACE.resumeUnder} under, then ${usual}`]
    : [over > 0 ? "warning" : "success", `${where}: ${other} at ${PACE.stopOver} over, back to ${usual} at ${PACE.resumeUnder} under`]));
  const five = q!.gemini!.fiveHour;
  if (q!.holdUntil && q!.holdUntil > now) lines.push(row("5-hour", ["warning", `${five ? `${percent(five.left * 100)} left, ` : ""}${other} until it resets ${fromNow(q!.holdUntil, now)}`]));
  else if (five) lines.push(row("5-hour", ["text", `${percent(five.left * 100)} left, ${other} under ${PACE.minFiveHourLeft}%`]));
  const claude = Object.values(TIERS).flat().find(([key]) => poolKey(key) === "antigravity/claude-*");
  const left = [q!.claude?.week && `${percent(q!.claude.week.left * 100)} left this week`, q!.claude?.fiveHour && `${percent(q!.claude.fiveHour.left * 100)} of its 5-hour limit`].filter(Boolean);
  if (claude && left.length) lines.push(row(nameOf(claude[0]), ["text", left.join(", ")]));
  const age = Math.round((now - q!.readAt!) / 60_000);
  if (age * 60_000 > 2 * PACE.readEveryMs) lines.push(row("Read", ["warning", `${age < 120 ? `${age} min` : `${Math.round(age / 60)} hours`} ago${pace.hold && q!.error ? `, so ${other} for now` : ""}`]));
  return lines;
}

/** The log of this month and the last, oldest first. */
function* logged(now: number) {
  const month = new Date(now);
  for (const at of [new Date(month.getFullYear(), month.getMonth() - 1, 1), month]) {
    let text = "";
    try { text = readFileSync(logFile(at), "utf8"); } catch {}
    for (const line of text.split("\n")) {
      try { yield { thisMonth: at === month, ...JSON.parse(line) }; } catch {}
    }
  }
}

/** The last time a tier's agents went to another model than the ones before them. */
function lastSwitch(now: number): Segment[][] {
  const model: Record<string, string> = {};
  let last: any;
  for (const e of logged(now)) {
    if (e.event !== "start" && e.event !== "switch") continue;
    if (model[e.tier] && model[e.tier] !== e.model) last = { ...e, from: model[e.tier] };
    model[e.tier] = e.model;
  }
  if (!last) return [];
  const [was, is] = namePair(last.from, last.model);
  return [row("Last switch", ["text", `${when(Date.parse(last.at))}, ${last.tier}`]), row("", ["dim", `${was} to ${is}${last.reason ? `, ${last.reason}` : ""}`])];
}

/** What OpenRouter charged, per tier. */
function spendLines(now: number): Segment[][] {
  const spent: Record<string, Record<string, number>> = {};
  for (const e of logged(now)) {
    if (e.event !== "spend") continue;
    const month = (spent[e.thisMonth ? "this month" : "last month"] ??= {});
    month[e.tier] = (month[e.tier] ?? 0) + e.usd;
  }
  return Object.entries(spent).map(([month, tiers]) =>
    row("DeepSeek", ["text", Object.entries(tiers).map(([tier, usd]) => `${tier} $${usd.toFixed(2)}`).join(", ")], ["dim", ` ${month}, this machine`]));
}

function showReport(registry: any): Report {
  const cooldowns = read();
  const now = Date.now();
  const users = tierUsers();
  const width = Math.max(...Object.values(TIERS).flat().map(([k]) => k.length));
  const lines: Segment[][] = [];
  for (const id of Object.keys(TIERS)) {
    if (lines.length) lines.push([]);
    lines.push([["accent", `tier/${id}`], ["dim", users[id]?.length ? `  used by ${users[id].join(", ")}` : "  not used by any agent or setting"]]);
    const statuses = statusOf(id, registry, cooldowns, now);
    const chosen = pick(statuses);
    statuses.forEach((s, i) => {
      const mark: Segment = s === chosen ? ["accent", "▶"] : MARK[s.state];
      const detail: Segment =
        s.state === "cooling" ? ["warning", `until ${when(s.until!)} (${fromNow(s.until!, now)}), ${s.note}`]
        : s.state === "unavailable" ? ["error", s.note!]
        : s.state === "held" ? ["warning", `held back: ${s.note}, ${s.back}`]
        : s === chosen ? ["accent", "in use"]
        : ["dim", "ready"];
      lines.push([["dim", `  ${i + 1} `], mark, ["text", ` ${pad(s.key, width)}  `], ["dim", `${pad(s.level, 7)} `], detail]);
    });
  }
  if (hasAntigravity(registry)) lines.push([], ...quotaLines(now), ...spendLines(now));
  lines.push([], [["dim", "▶ in use  ✓ ready  ◇ held back  ⏸ cooling down  ✗ unavailable    /tiers · /tiers reset [provider|provider/model]"]]);
  return { title: "Model tiers", lines };
}

/** The short view: the quota, what each tier uses now, and the last switch. */
function currentReport(registry: any): Report {
  const now = Date.now();
  const lines: Segment[][] = hasAntigravity(registry) ? [...quotaLines(now), []] : [];
  for (const [id, { index, key, out, statuses }] of Object.entries(inEffect(registry))) {
    // A model by two routes counts once, and only when both are cooling down.
    const usable = statuses.filter((s) => s.state !== "unavailable");
    const waiting = [...new Set(usable.map((s) => nameOf(s.key)))].flatMap((name) => {
      const routes = usable.filter((s) => nameOf(s.key) === name);
      return routes.every((s) => s.state === "cooling") ? [`${name} back ${fromNow(Math.min(...routes.map((s) => s.until!)), now)}`] : [];
    });
    if (out) { lines.push(row(id, ["error", `no model left: ${waiting.join(", ")}`])); continue; }
    const next = PACED.has(id) && statuses.slice(index + 1).find((s) => s.state === "ready" && nameOf(s.key) !== nameOf(key));
    lines.push(row(id, ["text", `${nameOf(key)} ${statuses[index].level}`], ["dim", next ? `, next ${nameOf(next.key)}` : ""], ["warning", waiting.length ? `; ${waiting.join(", ")}` : ""]));
  }
  if (!lines.length) lines.push([["dim", "None of the tiers' models are set up on this machine."]]);
  const last = lastSwitch(now);
  if (last.length) lines.push([], ...last);
  lines.push([], [["dim", "/tiers show: every model, and what DeepSeek cost"]]);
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

  const SUBCOMMANDS = ["show", "reset"];
  pi.registerCommand("tiers", {
    description: "Model tiers: /tiers shows the quota and what each tier uses now, /tiers show lists every model and DeepSeek's cost, /tiers reset [all|provider|provider/model]",
    getArgumentCompletions: (prefix: string) => {
      const items = SUBCOMMANDS.filter((s) => s.startsWith(prefix.trim())).map((s) => ({ value: s, label: s }));
      return items.length ? items : null;
    },
    handler: async (args: string, ctx: any) => {
      const [sub = "current", target] = args.trim().split(/\s+/).filter(Boolean);
      if (hasAntigravity(ctx.modelRegistry)) refreshQuota();
      const report =
        sub === "show" ? showReport(ctx.modelRegistry)
        : sub === "current" ? currentReport(ctx.modelRegistry)
        : sub === "reset" ? reset(target)
        : undefined;
      if (!report) {
        ctx.ui.notify(`Unknown /tiers command "${sub}". Use show or reset, or nothing for the short view.`, "warning");
        return;
      }
      pi.appendEntry<Report>(ENTRY, report);
    },
  });
}
