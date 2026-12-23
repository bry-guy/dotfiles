// Virtual models tier/advisor, tier/subagent and tier/notary: each tries its models in order
// and skips a model (or a whole provider) for a while after it hits a rate limit or quota error.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Level = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
const TIERS: Record<string, [string, Level][]> = {
  // Provider priority: google-ai-ultra -> antigravity -> anthropic -> openai-codex.
  advisor: [
    ["google-ai-ultra/gemini-4-carbon", "xhigh"],
    ["google-ai-ultra/gemini-4-neon", "xhigh"],
    ["antigravity/gemini-4-carbon", "xhigh"],
    ["antigravity/gemini-4-neon", "xhigh"],
    ["anthropic/claude-fable-5-2", "xhigh"],
  ],
  subagent: [
    ["google-ai-ultra/gemini-helium", "xhigh"],
    ["antigravity/gemini-helium", "xhigh"],
    ["antigravity/gemini-4-hydrogen", "xhigh"],
    ["anthropic/claude-haiku-5-5", "xhigh"],
    ["openai-codex/gpt-6-luna", "high"],
  ],
  notary: [
    ["google-ai-ultra/gemini-helium", "off"],
    ["antigravity/gemini-helium", "off"],
    ["antigravity/gemini-4-hydrogen", "off"],
    ["anthropic/claude-haiku-5-5", "off"],
    ["openai-codex/gpt-6-luna", "off"],
  ],
};

// Shared by every pi process and subagent on this machine, so one failure moves all of them along.
// Keys are "provider/model" for one model, or "provider/*" when a plan allowance covers the whole provider.
const COOLDOWN_FILE = join(homedir(), ".pi/agent/model-tiers-cooldown.json");
type Cooldown = { until: number; strikes: number; reason?: string };

const LIMITED = /429|rate.?limit|quota|usage limit|insufficient|billing|exhausted|overloaded|529|allowance/i;
// Plan allowances (monthly, weekly, 5-hour windows) run out for hours or days, and cover every model of the provider.
const ALLOWANCE = /allowance|quota|usage limit|limit reached|insufficient|billing|credits|exhausted|out of (tokens|credits)|monthly|weekly|daily limit/i;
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
  if (!LIMITED.test(error) && !anyError) return undefined;
  const now = Date.now();
  const all = read();
  const allowance = ALLOWANCE.test(error);
  const target = allowance ? providerKey(key) : key;
  const prev = all[target];
  const strikes = prev && prev.until + STRIKE_MEMORY_MS > now ? prev.strikes + 1 : 1;
  const resetAt = parseResetAt(error, now);
  let until: number;
  if (resetAt) until = resetAt + 30_000;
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

  for (const [id, order] of Object.entries(TIERS)) {
    pi.registerVirtualModel({
      provider: "tier",
      id,
      name: `tier ${id}`,
      contextWindow: 272_000,
      route(request: any, ctx: any) {
        if (request.reason === "retry" && request.failed) {
          recordFailure(keyOf(request.failed.model), request.failed.message?.errorMessage ?? "", { anyError: true });
        }
        const cooldowns = read();
        const now = Date.now();
        const usable = order
          .map(([key, level]) => ({ key, level, model: ctx.modelRegistry.find(...(key.split("/") as [string, string])) }))
          .filter((c) => c.model && ctx.modelRegistry.hasConfiguredAuth?.(c.model) !== false);
        if (usable.length === 0) throw new Error(`tier/${id}: none of its models are available`);
        const ready = usable.filter((c) => coolingUntil(cooldowns, c.key) <= now);
        // Tool follow-ups stay on the model that answered, which keeps its prompt cache.
        const previous = request.reason === "continuation" && request.previous && ready.find((c) => c.key === keyOf(request.previous.model));
        // All cooling down: try the one whose cooldown ends first.
        const pick = previous || ready[0] || usable.sort((a, b) => coolingUntil(cooldowns, a.key) - coolingUntil(cooldowns, b.key))[0];
        return { model: pick.model, thinkingLevel: pick.level };
      },
    } as any);
  }

  // Errors pi does not retry (hard quota) never reach route(); note them for the next request.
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
      ctx.ui.notify(`${lockout.key.slice(0, -2)} is out of its allowance; tier models skip it until ${when(lockout.until)}.`, "info");
    }
  });

  pi.registerCommand("tiers", {
    description: "Show or clear model-tier cooldowns: /tiers [clear [provider/model|provider|all]]",
    handler: async (args: string, ctx: any) => {
      const [sub, target] = args.trim().split(/\s+/);
      const all = read();
      if (sub === "clear") {
        for (const k of Object.keys(all)) {
          if (!target || target === "all" || k === target || k.startsWith(`${target}/`)) delete all[k];
        }
        write(all);
        ctx.ui.notify(`Cleared ${target && target !== "all" ? target : "all"} cooldowns.`, "info");
        return;
      }
      const now = Date.now();
      const active = Object.entries(all).filter(([, v]) => v.until > now).sort((a, b) => a[1].until - b[1].until);
      ctx.ui.notify(
        active.length
          ? active.map(([k, v]) => `${k} until ${when(v.until)} (strike ${v.strikes})${v.reason ? `: ${v.reason.slice(0, 80)}` : ""}`).join("\n")
          : "No models are cooling down.",
        "info",
      );
    },
  });
}
