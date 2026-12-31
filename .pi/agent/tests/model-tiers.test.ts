// Run: node --test ~/.pi/agent/tests/model-tiers.test.ts   (Node 22.18 or later; nothing leaves the machine)
// It uses a temporary home, a stand-in for pi and a stand-in `agy`. It lives outside extensions/, where pi would load it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

const HOME = mkdtempSync(join(tmpdir(), "model-tiers-"));
process.env.HOME = HOME;
process.env.GEMINI_API_KEY = "test-key";
const DIR = join(HOME, ".pi/agent");
const AGY = join(HOME, "agy");
process.env.AGY_BIN = AGY;

const STUBS: Record<string, string> = {
  "@earendil-works/pi-ai/compat": "export const openAICompletionsApi = () => ({ streamSimple() {} });",
  "@earendil-works/pi-tui": "export class Box { addChild() {} } export class Text {}",
};
registerHooks({
  resolve: (spec, ctx, next) =>
    spec in STUBS ? { url: `data:text/javascript,${encodeURIComponent(STUBS[spec])}`, shortCircuit: true } : next(spec, ctx),
});
const { default: extension, nextQuota, overPace, paceOf, parseUsage } = await import("../extensions/model-tiers.ts");

const HOUR = 3_600_000, DAY = 24 * HOUR;
const NEON = "antigravity/gemini-4-neon", HELIUM = "antigravity/gemini-helium", OPUS = "antigravity/claude-opus-5-5";
const DEEPSEEK = "openrouter/deepseek/deepseek-v4.1-flash-1214";
const GEMINI_OUT = "agy rate limit (ResourceExhausted): Antigravity quota exhausted; resets in 50h0m0s";
const OPUS_OUT = "agy rate limit (ResourceExhausted): Antigravity quota exhausted; resets in 3h0m0s";

/** The shape `agy usage --json` prints. */
const usage = ({ week = 1, weekReset = 7 * DAY, five = 1, claude = 1 } = {}, now = Date.now()) => JSON.stringify({
  status: "SUCCESS",
  command: { name: "usage", data: { groups: [
    { name: "Gemini Models", buckets: [
      { id: "gemini-weekly", window: "weekly", remaining_fraction: week, reset_time: new Date(now + weekReset).toISOString() },
      { id: "gemini-5h", window: "5h", remaining_fraction: five, reset_time: new Date(now + 2 * HOUR).toISOString() },
    ] },
    { name: "Claude and GPT models", buckets: [
      { id: "3p-weekly", window: "weekly", remaining_fraction: claude, reset_time: "1970-01-01T00:00:00Z" },
    ] },
  ] } },
});

/** Loads the extension as pi would. `absent` lists providers that aren't signed in. */
function load(absent = ["google-ai-ultra"]) {
  const tiers: Record<string, any> = {}, on: Record<string, any> = {}, commands: Record<string, any> = {};
  const entries: any[] = [];
  extension({
    registerProvider() {}, registerEntryRenderer() {},
    registerVirtualModel: (v: any) => { tiers[v.id] = v; },
    registerCommand: (name: string, c: any) => { commands[name] = c; },
    on: (name: string, f: any) => { on[name] = f; },
    appendEntry: (_: string, report: any) => entries.push(report),
  } as any);
  const modelRegistry = { find: (provider: string, id: string) => ({ provider, id }), hasConfiguredAuth: (m: any) => !absent.includes(m.provider) };
  const model = (key: string) => ({ provider: key.split("/")[0], id: key.slice(key.indexOf("/") + 1) });
  return {
    /** One session on a tier; it carries router state as pi does. */
    session(tier: string) {
      let state: any, previous: any;
      return {
        ask(reason = "user", extra = {}) {
          const r = tiers[tier].route({ reason, thinkingLevel: "high", state: reason === "direct" ? undefined : state, previous, ...extra }, { modelRegistry });
          if (r.state && reason !== "direct") state = r.state;
          previous = { model: r.model };
          return `${r.model.provider}/${r.model.id} ${r.thinkingLevel}`;
        },
        /** Ends a request; returns the message the extension replaced it with, if it did. */
        finish(key: string, errorMessage?: string, cost = 0, content: any[] = [{ type: "text", text: "answer" }]) {
          const { provider, id } = model(key);
          return on.message_end(
            { message: { role: "assistant", provider, model: id, content, stopReason: errorMessage ? "error" : "stop", errorMessage, usage: { input: 10, output: 5, cacheRead: 0, cost: { total: cost } } } },
            { modelRegistry, model: { provider: "tier", id: tier } },
          )?.message;
        },
        end(key: string, errorMessage?: string, cost = 0) { return this.finish(key, errorMessage, cost)?.errorMessage; },
      };
    },
    async tiers(args = "") {
      await commands.tiers.handler(args, { modelRegistry, ui: { notify() {} } });
      return entries.at(-1).lines.map((l: any[]) => l.map(([, t]) => t).join("")).join("\n") as string;
    },
  };
}

const quotaFile = join(DIR, "model-tiers-quota.json");
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const setQuota = (q: object) => writeFileSync(quotaFile, JSON.stringify({ triedAt: Date.now(), ...q }));
const setReading = (r: Parameters<typeof usage>[0], prev?: any) => setQuota(nextQuota(prev, parseUsage(usage(r))));
const setAgy = (script: string) => writeFileSync(AGY, `#!/bin/sh\necho x >> "${HOME}/calls"\n${script}\n`, { mode: 0o755 });
const calls = () => (existsSync(join(HOME, "calls")) ? readFileSync(join(HOME, "calls"), "utf8").length / 2 : 0);
const events = () => readdirSync(DIR).filter((f) => f.startsWith("model-tiers-log"))
  .flatMap((f) => readFileSync(join(DIR, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)));
const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(done(), "timed out");
};

beforeEach(() => {
  rmSync(DIR, { recursive: true, force: true });
  rmSync(join(HOME, "calls"), { force: true });
  mkdirSync(DIR, { recursive: true });
  setAgy("exit 1");
});

test("each tier's first model, and the Claude login only for the advisor", () => {
  setReading({ week: 0.9 });
  const pi = load();
  assert.equal(pi.session("main").ask(), `${NEON} high`);
  assert.equal(pi.session("advisor").ask(), "anthropic/claude-opus-5-6 xhigh");
  assert.equal(pi.session("worker").ask(), `${OPUS} medium`);
  assert.equal(pi.session("subagent").ask(), `${HELIUM} medium`);
});

test("pace: leaves at 10 points over, comes back at 5 under, and stays put in between", () => {
  const start = Date.now(), end = start + 7 * DAY;
  let q: any;
  const at = (hours: number, used: number) => {
    const now = start + hours * HOUR;
    q = nextQuota(q, parseUsage(usage({ week: 1 - used / 100, weekReset: end - now }, now), now), now);
    return paceOf(q, now).hold;
  };
  // An even pace to 85% is about 0.506 points an hour.
  assert.equal(at(20, 15), false); // 5 over
  assert.equal(at(20, 20.5), true); // 10 over
  for (const h of [25, 30, 35, 40, 45, 50]) assert.equal(at(h, 20.5), true, `flapped at ${h}h`); // back to 5 under by 50.4h
  assert.equal(at(51, 20.5), false);
  for (const used of [22, 26, 30, 35]) assert.equal(at(51, used), false, `flapped at ${used}%`);
  assert.equal(at(51, 36), true);
});

test("pace: a new week starts clean, also when the last one ended over pace", () => {
  const now = Date.now();
  const over = nextQuota(undefined, parseUsage(usage({ week: 0.01, weekReset: 10 * 60_000 }, now), now), now);
  assert.equal(paceOf(over, now).hold, true);
  assert.equal(paceOf(over, now + 11 * 60_000).hold, false); // Reset since the reading.
  const later = now + HOUR;
  const fresh = nextQuota(over, parseUsage(usage({ week: 0.97, weekReset: 7 * DAY - 50 * 60_000 }, later), later), later);
  assert.equal(paceOf(fresh, later).hold, false);
});

test("pace: under 20% of the 5-hour limit holds until that limit resets", () => {
  const now = Date.now();
  const q = nextQuota(undefined, parseUsage(usage({ week: 0.9, five: 0.15 }, now), now), now);
  assert.equal(paceOf(q, now).hold, true);
  const recovered = nextQuota(q, parseUsage(usage({ week: 0.9, five: 0.3 }, now + HOUR), now + HOUR), now + HOUR);
  assert.equal(paceOf(recovered, now + HOUR).hold, true);
  assert.equal(paceOf({ ...recovered, readAt: now + 3 * HOUR }, now + 3 * HOUR).hold, false);
});

test("an unused quota with no reset time is on pace; an answer without one is an error", () => {
  assert.equal(overPace({ left: 1 }), 0);
  assert.throws(() => parseUsage('{"command":{"data":{"groups":[]}}}'), /no weekly Gemini limit/);
});

test("workers: Opus 5.5 to its end, then Helium on pace, then DeepSeek over pace", () => {
  setReading({ week: 0.95 });
  const pi = load();
  const w = pi.session("worker");
  assert.equal(w.ask(), `${OPUS} medium`);
  assert.match(w.end(OPUS, OPUS_OUT)!, /trying antigravity\/gemini-helium/);
  assert.equal(w.ask("retry", { failed: undefined }), `${HELIUM} xhigh`);
  setReading({ week: 0.5 });
  assert.equal(pi.session("worker").ask(), `${DEEPSEEK} max`);
});

test("a worker keeps its model when the pace changes, and moves only when that model fails", () => {
  setReading({ week: 0.5 });
  const pi = load();
  pi.session("worker").end(OPUS, OPUS_OUT);
  const slow = pi.session("worker");
  assert.equal(slow.ask(), `${DEEPSEEK} max`);
  setReading({ week: 0.95 });
  const fast = pi.session("worker");
  assert.equal(fast.ask(), `${HELIUM} xhigh`);
  assert.equal(slow.ask(), `${DEEPSEEK} max`);
  setReading({ week: 0.5 });
  assert.equal(fast.ask("continuation"), `${HELIUM} xhigh`);
  assert.equal(fast.ask(), `${HELIUM} xhigh`);
  assert.equal(fast.ask("direct"), `${HELIUM} xhigh`);
  fast.end(HELIUM, GEMINI_OUT);
  assert.equal(fast.ask("retry"), `${DEEPSEEK} max`);
  assert.deepEqual(events().filter((e) => e.event === "start").map((e) => [e.from, e.model]), [[undefined, DEEPSEEK], [undefined, HELIUM], [HELIUM, DEEPSEEK]]);
});

test("no recent reading: new workers use DeepSeek, or Helium when DeepSeek is out too", () => {
  const pi = load();
  pi.session("worker").end(OPUS, OPUS_OUT);
  assert.equal(pi.session("worker").ask(), `${DEEPSEEK} max`);
  setReading({ week: 0.95 });
  setQuota({ ...readJson(quotaFile), readAt: Date.now() - HOUR });
  assert.equal(pi.session("worker").ask(), `${DEEPSEEK} max`);
  assert.equal(load(["google-ai-ultra", "openrouter"]).session("worker").ask(), `${HELIUM} xhigh`);
});

test("the pace slows subagents too, but never main or the advisor", () => {
  setReading({ week: 0.5 });
  const pi = load();
  assert.equal(pi.session("subagent").ask(), `${DEEPSEEK} low`);
  assert.equal(pi.session("main").ask(), `${NEON} high`);
  const advisor = pi.session("advisor");
  advisor.end("anthropic/claude-opus-5-6", "429 usage limit reached, resets in 3h");
  assert.equal(advisor.ask("retry"), `${NEON} xhigh`);
});

test("the advisor's final answer says when a stand-in gave it", () => {
  const advisor = load().session("advisor");
  const opus = "anthropic/claude-opus-5-6";
  assert.equal(advisor.finish(opus), undefined);
  advisor.finish(opus, "429 weekly usage limit reached, resets in 30h");
  assert.equal(advisor.finish(NEON, undefined, 0, [{ type: "text", text: "looking" }, { type: "toolCall" }]), undefined);
  assert.equal(advisor.finish(NEON).content[1].text, "\n\n(This advice is from gemini-4-neon, standing in for claude-opus-5-6: weekly allowance used up.)");
  assert.equal(load().session("main").finish(NEON), undefined);
});

test("Antigravity's two quotas run out separately; a lost login covers both", () => {
  setReading({ week: 0.95 });
  const pi = load();
  const main = pi.session("main");
  pi.session("worker").end(OPUS, OPUS_OUT);
  assert.equal(main.ask(), `${NEON} high`);
  main.end(NEON); // A Gemini success leaves the Claude lockout in place.
  assert.equal(pi.session("worker").ask(), `${HELIUM} xhigh`);
  assert.deepEqual(Object.keys(readJson(join(DIR, "model-tiers-cooldown.json"))), ["antigravity/claude-*"]);

  clearLockouts();
  main.end(NEON, GEMINI_OUT);
  assert.equal(main.ask("retry"), `${OPUS} high`);
  assert.equal(pi.session("subagent").ask(), `${DEEPSEEK} low`);

  clearLockouts();
  pi.session("worker").end(OPUS, "401 unauthorized");
  assert.equal(pi.session("subagent").ask(), `${DEEPSEEK} low`);

  function clearLockouts() { rmSync(join(DIR, "model-tiers-cooldown.json"), { force: true }); }
});

test("a lockout from the old version counts for the Gemini quota only", () => {
  setReading({ week: 0.95 });
  writeFileSync(join(DIR, "model-tiers-cooldown.json"), JSON.stringify({ "antigravity/*": { until: Date.now() + DAY, strikes: 1, reason: GEMINI_OUT } }));
  assert.equal(load().session("main").ask(), `${OPUS} high`);
});

test("main with nothing left stops and says when each model is back", () => {
  const pi = load();
  const main = pi.session("main");
  assert.match(main.end(NEON, GEMINI_OUT)!, /trying antigravity\/claude-opus-5-5/);
  const message = main.end(OPUS, OPUS_OUT)!;
  assert.match(message, /^tier\/main has no model left to use\.\nantigravity\/gemini-4-neon: quota used up, back .+ \(in 2d 2h\)\.\nantigravity\/claude-opus-5-5: quota used up, back .+ \(in 3h/);
  assert.doesNotMatch(message, /rate.?limit|unavailable|timeout|exhausted/i); // Words that make pi retry.
});

test("reads agy once for many requests, without the Gemini key, and logs the change of pace", async () => {
  writeFileSync(join(HOME, "usage.json"), usage({ week: 0.5 }));
  setAgy(`[ -z "$GEMINI_API_KEY" ] || exit 2\n[ "$1 $2" = "usage --json" ] || exit 3\ncat "${HOME}/usage.json"`);
  const pi = load();
  for (let i = 0; i < 20; i++) pi.session("main").ask();
  await until(() => !!readJson(quotaFile).readAt);
  assert.equal(calls(), 1);
  assert.equal(readJson(quotaFile).saving, true);
  assert.match(events().find((e) => e.event === "pace").why, /50 points over pace, back at 5 under/);
  for (let i = 0; i < 20; i++) pi.session("main").ask();
  assert.equal(calls(), 1);
});

test("a failed check is kept with its reason and not repeated at once", async () => {
  setAgy('echo "unexpected argument: usage" >&2; exit 2');
  const pi = load();
  pi.session("main").ask();
  await until(() => !!readJson(quotaFile).error);
  pi.session("main").ask();
  assert.equal(calls(), 1);
  assert.match(await pi.tiers(), /quota check failed: unexpected argument: usage/);
});

test("work machines never start agy and see no quota lines", async () => {
  const pi = load(["google-ai-ultra", "antigravity"]);
  assert.doesNotMatch(await pi.tiers(), /quota/i);
  assert.equal(existsSync(quotaFile), false);
});

test("/tiers shows the pace, the reason, and what DeepSeek cost per tier", async () => {
  setReading({ week: 0.5 });
  const pi = load();
  pi.session("worker").end(DEEPSEEK, undefined, 1.25);
  pi.session("subagent").end(DEEPSEEK, undefined, 0.5);
  const text = await pi.tiers();
  assert.match(text, /gemini-helium .*held back: 50 points over pace, back at 5 under/);
  assert.match(text, /Gemini +week 50% left/);
  assert.match(text, /50 points over pace, back at 5 under; new workers and subagents leave Gemini alone/);
  assert.match(text, /DeepSeek this month, this machine: worker \$1\.25, subagent \$0\.50/);
});
