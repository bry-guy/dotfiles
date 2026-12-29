// Virtual models tier/main, tier/advisor, tier/subagent and tier/notary: each tries its models in order and skips a
// model (or a whole provider) for a while after it hits a limit, loses its login, or is retired. The message that hit
// the error is sent again to the next model.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";

type Level = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
const TIERS: Record<string, [string, Level][]> = {
  // Provider priority: google-ai-ultra -> antigravity -> anthropic -> openai-codex. The exception is notary: its many
  // small background calls go to cheap metered models and stay off Antigravity, where each one adds thousands of tokens.
  // The default for new sessions: first in enabledModels in settings.json##default.
  main: [
    ["google-ai-ultra/gemini-4-neon", "medium"],
    ["antigravity/gemini-4-neon", "medium"],
    ["anthropic/claude-opus-5-6", "medium"],
  ],
  advisor: [
    ["google-ai-ultra/gemini-4-carbon", "xhigh"],
    ["antigravity/gemini-4-carbon", "xhigh"],
    ["anthropic/claude-opus-5-6", "xhigh"],
  ],
  subagent: [
    ["google-ai-ultra/gemini-helium", "xhigh"],
    ["antigravity/gemini-helium", "xhigh"],
    ["antigravity/gemini-4-hydrogen", "xhigh"],
    ["anthropic/claude-haiku-5-5", "xhigh"],
    ["openai-codex/gpt-6-luna", "high"],
  ],
  notary: [
    ["openrouter/deepseek/deepseek-v4.1-flash-1214", "off"],
    ["google/gemini-3.5-flash-lite", "minimal"], // The lowest level it has. Paid through GEMINI_API_KEY, not the Ultra quota.
    ["anthropic/claude-haiku-5-5", "off"],
    ["openai-codex/gpt-6-luna", "off"],
  ],
};

// OpenRouter models sent to the cheapest host first (it still falls back to others). By default OpenRouter also weighs
// speed and reliability, and the hosts' prices for one model differ many times over.
const CHEAPEST_HOST = new Set(["deepseek/deepseek-v4.1-flash-1214"]);

// Tiers whose thinking level can be changed in the session; the others always use the level listed above.
const ADJUSTABLE: Record<string, Level[]> = { main: ["off", "low", "medium", "high", "xhigh"] };

// Shared by every pi process and subagent on this machine, so one failure moves all of them along.
// Keys are "provider/model" for one model, or "provider/*" when a plan allowance covers the whole provider.
const COOLDOWN_FILE = join(homedir(), ".pi/agent/model-tiers-cooldown.json");
type Cooldown = { until: number; strikes: number; reason?: string };

const LIMITED = /429|rate.?limit|quota|usage limit|insufficient|billing|exhausted|overloaded|529|allowance/i;
// Plan allowances (monthly, weekly, 5-hour windows) run out for hours or days, and cover every model of the provider.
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
  return out;
};
const write = (all: Record<string, Cooldown>) => {
  // Drop entries nobody will consult again, then replace the file atomically.
  const now = Date.now();
  for (const [k, v] of Object.entries(all)) if (v.until + STRIKE_MEMORY_MS < now) delete all[k];
  mkdirSync(dirname(COOLDOWN_FILE), { recursive: true });
  const tmp = `${COOLDOWN_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 1));
  renameSync(tmp, COOLDOWN_FILE);
};

const providerKey = (key: string) => `${key.split("/")[0]}/*`;
const coolingUntil = (all: Record<string, Cooldown>, key: string) =>
  Math.max(all[key]?.until ?? 0, all[providerKey(key)]?.until ?? 0);

/** Records a failed request and returns the new lockout, or undefined when the error isn't worth one. */
function recordFailure(key: string, error = "", { anyError = false } = {}): { key: string; until: number; strikes: number } | undefined {
  const broken = LOGGED_OUT.test(error) || GONE.test(error);
  if (!LIMITED.test(error) && !broken && !BRIDGE_DOWN.test(error) && !anyError) return undefined;
  const now = Date.now();
  const all = read();
  // A per-model credit requirement (Claude Fable) says nothing about the provider's other models.
  const allowance = !broken && ALLOWANCE.test(error) && !/credits are required for this model/i.test(error);
  const target = allowance || LOGGED_OUT.test(error) ? providerKey(key) : key;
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
  if (!all[key] && !all[providerKey(key)]) return;
  delete all[key];
  delete all[providerKey(key)];
  write(all);
}

const keyOf = (m: { provider: string; id: string }) => `${m.provider}/${m.id}`;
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

type Status = {
  key: string;
  level: Level;
  model?: any;
  state: "ready" | "cooling" | "unavailable";
  until?: number;
  note?: string;
};

/** Where each tier model stands right now, in the tier's fallback order. */
function statusOf(order: [string, Level][], registry: any, cooldowns: Record<string, Cooldown>, now = Date.now()): Status[] {
  return order.map(([key, level]) => {
    const slash = key.indexOf("/");
    const model = registry.find(key.slice(0, slash), key.slice(slash + 1));
    if (!model) return { key, level, state: "unavailable", note: "not in the model list" };
    if (registry.hasConfiguredAuth?.(model) === false) return { key, level, model, state: "unavailable", note: "not logged in" };
    const until = coolingUntil(cooldowns, key);
    if (until <= now) return { key, level, model, state: "ready" };
    const own = cooldowns[key]?.until ?? 0;
    const blocking = (cooldowns[providerKey(key)]?.until ?? 0) >= own ? cooldowns[providerKey(key)] : cooldowns[key];
    return { key, level, model, state: "cooling", until, note: why(blocking?.reason) };
  });
}

/** The first ready model, or, when every usable model is cooling down, the one that frees up first. */
const pick = (statuses: Status[]) => {
  const usable = statuses.filter((s) => s.state !== "unavailable");
  return usable.find((s) => s.state === "ready") ?? usable.sort((a, b) => (a.until ?? 0) - (b.until ?? 0))[0];
};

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
  try {
    const advisor = JSON.parse(readFileSync(join(homedir(), ".config/rpiv-advisor/advisor.json"), "utf8"));
    if (typeof advisor.modelKey === "string" && advisor.modelKey.startsWith("tier/")) add(advisor.modelKey.slice(5), "advisor tool");
  } catch {}
  return users;
}

// /tiers output goes into the transcript as a custom entry: it stays on screen and is never sent to the model.
type Segment = [style: string, text: string];
type Report = { title: string; lines: Segment[][] };
const ENTRY = "model-tiers-report";
const MARK: Record<Status["state"], Segment> = { ready: ["success", "✓"], cooling: ["warning", "⏸"], unavailable: ["error", "✗"] };
const pad = (s: string, n: number) => s.padEnd(n);

function showReport(registry: any): Report {
  const cooldowns = read();
  const now = Date.now();
  const users = tierUsers();
  const width = Math.max(...Object.values(TIERS).flat().map(([k]) => k.length));
  const lines: Segment[][] = [];
  for (const [id, order] of Object.entries(TIERS)) {
    if (lines.length) lines.push([]);
    lines.push([["accent", `tier/${id}`], ["dim", users[id]?.length ? `  used by ${users[id].join(", ")}` : "  not used by any agent or setting"]]);
    const statuses = statusOf(order, registry, cooldowns, now);
    const chosen = pick(statuses);
    statuses.forEach((s, i) => {
      const mark: Segment = s === chosen ? ["accent", "▶"] : MARK[s.state];
      const detail: Segment =
        s.state === "cooling" ? ["warning", `until ${when(s.until!)} (${fromNow(s.until!, now)}), ${s.note}`]
        : s.state === "unavailable" ? ["error", s.note!]
        : s === chosen ? ["accent", "in use"]
        : ["dim", "ready"];
      lines.push([["dim", `  ${i + 1} `], mark, ["text", ` ${pad(s.key, width)}  `], ["dim", `${pad(s.level, 7)} `], detail]);
    });
  }
  lines.push([], [["dim", "▶ in use  ✓ ready  ⏸ cooling down  ✗ unavailable    /tiers current · /tiers reset [provider|provider/model]"]]);
  return { title: "Model tiers", lines };
}

function currentReport(registry: any): Report {
  const cooldowns = read();
  const now = Date.now();
  const lines: Segment[][] = [];
  const width = Math.max(...Object.keys(TIERS).map((id) => id.length + 5));
  for (const [id, order] of Object.entries(TIERS)) {
    const chosen = pick(statusOf(order, registry, cooldowns, now));
    const target: Segment = !chosen ? ["error", "no usable model"]
      : chosen.state === "cooling" ? ["warning", `${chosen.key} (${chosen.level}), all cooling down; it frees up first`]
      : ["text", `${chosen.key} (${chosen.level})`];
    lines.push([["accent", `  ${pad(`tier/${id}`, width)}`], ["dim", " → "], target]);
  }
  const active = Object.entries(cooldowns).filter(([, v]) => v.until > now).sort((a, b) => a[1].until - b[1].until);
  lines.push([], [["accent", active.length ? "Cooling down" : "Nothing is cooling down."]]);
  const label = (k: string) => (k.endsWith("/*") ? `${k.slice(0, -2)} (all models)` : k);
  const lw = Math.max(0, ...active.map(([k]) => label(k).length));
  for (const [k, v] of active) {
    lines.push([["text", `  ${pad(label(k), lw)}  `], ["warning", `until ${when(v.until)} (${fromNow(v.until, now)})`], ["dim", `  ${why(v.reason)}`]]);
  }
  return { title: "Model tiers in effect", lines };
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

  for (const [id, order] of Object.entries(TIERS)) {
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
        const statuses = statusOf(order, ctx.modelRegistry, read());
        if (!statuses.some((s) => s.state !== "unavailable")) throw new Error(`tier/${id}: none of its models are available`);
        // Tool follow-ups stay on the model that answered, which keeps its prompt cache.
        const previous = request.reason === "continuation" && request.previous
          && statuses.find((s) => s.state === "ready" && s.key === keyOf(request.previous.model));
        const chosen = previous || pick(statuses)!;
        return { model: chosen.model, thinkingLevel: ADJUSTABLE[id] ? request.thinkingLevel : chosen.level };
      },
    } as any);
  }

  // Pi does not retry used-up quotas or lost logins. Record the failure, then reword the error as temporary so pi sends
  // the message again and route() picks the next model.
  pi.on("message_end", (event: any, ctx: any) => {
    const m = event.message;
    if (m?.role !== "assistant") return;
    const key = `${m.provider}/${m.model}`;
    if (!isTierModel(key)) return;
    if (m.stopReason !== "error") {
      if (m.stopReason !== "aborted") recordSuccess(key);
      return;
    }
    const lockout = recordFailure(key, m.errorMessage ?? "");
    if (lockout && lockout.key.endsWith("/*") && ctx?.hasUI) {
      ctx.ui.notify(`${lockout.key.slice(0, -2)}: ${why(m.errorMessage)}; tier models skip it until ${when(lockout.until)}.`, "info");
    }
    if (!lockout || ctx?.model?.provider !== "tier" || !TIERS[ctx.model.id]) return;
    const next = pick(statusOf(TIERS[ctx.model.id], ctx.modelRegistry, read()));
    if (next?.state !== "ready" || next.key === key) return;
    return { message: { ...m, errorMessage: `${key}: ${why(m.errorMessage)}. Provider temporarily unavailable; trying ${next.key}.` } };
  });

  pi.registerEntryRenderer<Report>(ENTRY, (entry, _options, theme) => {
    const report = entry.data ?? { title: "Model tiers", lines: [] };
    const paint = ([style, text]: Segment) => (style === "text" ? text : theme.fg(style as any, text));
    const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
    box.addChild(new Text(theme.bold(report.title), 0, 0));
    for (const line of report.lines) box.addChild(new Text(line.map(paint).join(""), 0, 0));
    return box;
  });

  const SUBCOMMANDS = ["show", "current", "reset"];
  pi.registerCommand("tiers", {
    description: "Model tiers: /tiers [show] lists every tier, /tiers current shows what's in effect and cooling down, /tiers reset [all|provider|provider/model]",
    getArgumentCompletions: (prefix: string) => {
      const items = SUBCOMMANDS.filter((s) => s.startsWith(prefix.trim())).map((s) => ({ value: s, label: s }));
      return items.length ? items : null;
    },
    handler: async (args: string, ctx: any) => {
      const [sub = "show", target] = args.trim().split(/\s+/).filter(Boolean);
      const report =
        sub === "show" ? showReport(ctx.modelRegistry)
        : sub === "current" ? currentReport(ctx.modelRegistry)
        : sub === "reset" ? reset(target)
        : undefined;
      if (!report) {
        ctx.ui.notify(`Unknown /tiers command "${sub}". Use show, current, or reset.`, "warning");
        return;
      }
      pi.appendEntry<Report>(ENTRY, report);
    },
  });
}
