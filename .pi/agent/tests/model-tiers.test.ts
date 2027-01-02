// Run: node --test ~/.pi/agent/tests/model-tiers.test.ts   (Node 22.18 or later; nothing leaves the machine)
// It uses a temporary home, a stand-in for pi and a stand-in `agy`. It lives outside extensions/, where pi would load it.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

// The multi-process test starts this file again as an open pi session that shares the home.
const child = process.argv[2] === "session";
const HOME = child ? process.env.HOME! : mkdtempSync(join(tmpdir(), "model-tiers-"));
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
  const entries: any[] = [], notices: string[] = [];
  extension({
    registerProvider() {}, registerEntryRenderer() {},
    registerVirtualModel: (v: any) => { tiers[v.id] = v; },
    registerCommand: (name: string, c: any) => { commands[name] = c; },
    on: (name: string, f: any) => { on[name] = f; },
    appendEntry: (_: string, report: any) => entries.push(report),
  } as any);
  const modelRegistry = { find: (provider: string, id: string) => ({ provider, id }), hasConfiguredAuth: (m: any) => !absent.includes(m.provider) };
  const model = (key: string) => ({ provider: key.split("/")[0], id: key.slice(key.indexOf("/") + 1) });
  const screen = { hasUI: true, modelRegistry, ui: { notify: (text: string, type: string) => notices.push(`${type}: ${text}`) } };
  return {
    notices,
    /** Opens this session's screen, which starts watching for tiers that change. */
    open: () => on.session_start({ reason: "startup" }, screen),
    close: () => on.session_shutdown({}, screen),
    /** One conversation on a tier; it carries router state and the last answer as pi does. */
    session(tier: string) {
      let state: any, previous: any;
      return {
        ask(reason = "user") {
          const messages = [{ role: "user" }, { role: "assistant" }, { role: reason === "continuation" ? "toolResult" : "user" }];
          const r = tiers[tier].route({ reason, thinkingLevel: "high", state: reason === "direct" ? undefined : state, previous, messages }, { modelRegistry });
          if (r.state && reason !== "direct") state = r.state;
          previous = { model: r.model };
          return `${r.model.provider}/${r.model.id} ${r.thinkingLevel}`;
        },
        /** Ends a request; returns the message the extension replaced it with, if it did. */
        finish(key: string, errorMessage?: string, cost = 0, content: any[] = [{ type: "text", text: "answer" }]) {
          const { provider, id } = model(key);
          return on.message_end(
            { message: { role: "assistant", provider, model: id, content, stopReason: errorMessage ? "error" : "stop", errorMessage, usage: { input: 10, output: 5, cacheRead: 0, cost: { total: cost } } } },
            { ...screen, model: { provider: "tier", id: tier } },
          )?.message;
        },
        end(key: string, errorMessage?: string, cost = 0) { return this.finish(key, errorMessage, cost)?.errorMessage; },
      };
    },
    async tiers(args = "show") {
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

if (child) {
  const pi = load();
  pi.open();
  process.on("message", () => process.send!(pi.notices));
  process.send!("open");
  await new Promise(() => {}); // The parent ends it.
}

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
  assert.equal(w.ask("retry"), `${HELIUM} xhigh`);
  setReading({ week: 0.5 });
  assert.equal(pi.session("worker").ask(), `${DEEPSEEK} max`);
});

test("running agents move with the pace, both ways, by their next request", () => {
  setReading({ week: 0.5 });
  const pi = load();
  pi.session("worker").end(OPUS, OPUS_OUT);
  const w = pi.session("worker");
  assert.equal(w.ask(), `${DEEPSEEK} max`);
  setReading({ week: 0.95 });
  assert.equal(w.ask("continuation"), `${HELIUM} xhigh`);
  // Antigravity is waiting for the tool results of its own turn, so that turn ends on Helium.
  setReading({ week: 0.5 });
  assert.equal(w.ask("continuation"), `${HELIUM} xhigh`);
  assert.equal(w.ask(), `${DEEPSEEK} max`);
  assert.deepEqual(events().map((e) => [e.event, e.from, e.model]), [["start", undefined, DEEPSEEK], ["switch", DEEPSEEK, HELIUM], ["switch", HELIUM, DEEPSEEK]]);
  assert.match(events().at(-1).reason, /50 points over pace/);
});

test("an Antigravity model that fails inside its turn is replaced at once", () => {
  setReading({ week: 0.95 });
  const w = load().session("subagent");
  w.ask();
  assert.equal(w.ask("continuation"), `${HELIUM} medium`);
  w.end(HELIUM, GEMINI_OUT);
  assert.equal(w.ask("retry"), `${DEEPSEEK} low`);
});

test("main stays on its model within a turn and returns to Neon on the next message", () => {
  const pi = load();
  const main = pi.session("main");
  main.end(NEON, GEMINI_OUT);
  assert.equal(main.ask("retry"), `${OPUS} high`);
  main.end(NEON); // Another session finds Neon working again.
  assert.equal(main.ask("continuation"), `${OPUS} high`);
  assert.equal(main.ask(), `${NEON} high`);
});

test("failing checks move workers to DeepSeek, or Helium when that is out too; an idle machine doesn't", () => {
  const pi = load();
  pi.session("worker").end(OPUS, OPUS_OUT);
  assert.equal(pi.session("worker").ask(), `${HELIUM} xhigh`); // Nothing read yet.
  setReading({ week: 0.95 });
  setQuota({ ...readJson(quotaFile), readAt: Date.now() - HOUR });
  assert.equal(pi.session("worker").ask(), `${HELIUM} xhigh`);
  setQuota({ ...readJson(quotaFile), error: "no answer" });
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

test("every open session warns once per fallback, whichever process hit it, and notes the return", async () => {
  setReading({ week: 0.95 });
  const sessions = Array.from({ length: 4 }, () => fork(import.meta.filename, ["session"], { env: process.env, silent: true }));
  const hear = (p: any) => new Promise<any>((r) => p.once("message", r));
  const ask = () => Promise.all(sessions.map((p) => { const heard = hear(p); p.send("notices"); return heard as Promise<string[]>; }));
  const all = async (n: number) => {
    let heard = await ask();
    for (let i = 0; i < 40 && heard.some((h) => h.length < n); i++) { await new Promise((r) => setTimeout(r, 250)); heard = await ask(); }
    return heard;
  };
  try {
    await Promise.all(sessions.map(hear));
    // A subagent has no screen, and this process has none open.
    load().session("worker").end(OPUS, OPUS_OUT);
    for (const h of await all(1)) assert.match(h[0], /^warning: tier\/worker moved from Opus 5\.5 to Helium: quota used up, back .+ \(in 3h/);
    setReading({ week: 0.5 });
    for (const h of await all(2)) {
      assert.match(h[1], /^warning: tier\/worker moved from Helium to DeepSeek: 50 points over pace, back .+ at the earliest\.\ntier\/subagent moved from/);
      assert.doesNotMatch(h[1], /tier\/(main|advisor)/);
    }
    setReading({ week: 0.96 });
    for (const h of await all(3)) assert.equal(h[2], "info: tier/worker is back on Helium.\ntier/subagent is back on Helium.");
    await new Promise((r) => setTimeout(r, 7_000)); // Two more looks: nothing is repeated.
    assert.deepEqual((await ask()).map((h) => h.length), [3, 3, 3, 3]);
  } finally { for (const p of sessions) p.kill(); }
});

test("the session that hits the limit warns at once, and once when nothing is left", () => {
  const pi = load();
  pi.open();
  const main = pi.session("main");
  main.end(NEON, GEMINI_OUT);
  assert.match(pi.notices[0], /^warning: tier\/main moved from Neon to Opus 5\.5: quota used up, back/);
  main.end(OPUS, OPUS_OUT);
  main.end(OPUS, OPUS_OUT);
  assert.equal(pi.notices.length, 2);
  assert.match(pi.notices[1], /^warning: tier\/main has no model left\. Neon: .+; Opus 5\.5: .+/);
  pi.close();
});

test("reads agy once for many requests, without the Gemini key, and logs the change of pace", async () => {
  writeFileSync(join(HOME, "usage.json"), usage({ week: 0.5 }));
  setAgy(`[ -z "$GEMINI_API_KEY" ] || exit 2\n[ "$1 $2" = "usage --json" ] || exit 3\ncat "${HOME}/usage.json"`);
  const pi = load();
  for (let i = 0; i < 20; i++) pi.session("main").ask();
  await until(() => !!readJson(quotaFile).readAt);
  assert.equal(calls(), 1);
  assert.equal(readJson(quotaFile).saving, true);
  assert.match(events().find((e) => e.event === "pace").why, /50 points over pace/);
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

test("/tiers show lists every model, with what DeepSeek cost per tier", async () => {
  setReading({ week: 0.5 });
  const pi = load();
  pi.session("worker").end(DEEPSEEK, undefined, 1.25);
  pi.session("subagent").end(DEEPSEEK, undefined, 0.5);
  const text = await pi.tiers();
  assert.match(text, /gemini-helium .*held back: 50 points over pace, back .+ at the earliest/);
  assert.match(text, /DeepSeek +worker \$1\.25, subagent \$0\.50 this month, this machine/);
});

test("/tiers is short: the quota, its thresholds, each tier's model, and the last switch", async () => {
  const pi = load();
  // 4 days in: 48.6% is on pace.
  setReading({ week: 0.44, weekReset: 3 * DAY, five: 0.71, claude: 0.4 });
  pi.session("subagent").ask();
  assert.equal(await pi.tiers(""), `
Gemini week  56% used, 49% is on pace
             7 over: DeepSeek at 10 over, back to Helium at 5 under
5-hour       71% left, DeepSeek under 20%
Opus 5.5     40% left this week

main         Neon high
advisor      Opus 5.6 xhigh
worker       Opus 5.5 medium, next Helium
subagent     Helium medium, next DeepSeek

/tiers show: every model, and what DeepSeek cost`.trim());

  setReading({ week: 0.4, weekReset: 3 * DAY, five: 0.1, claude: 0 });
  pi.session("worker").end(OPUS, OPUS_OUT);
  pi.session("subagent").ask();
  const text = await pi.tiers("");
  assert.match(text, /11 over: DeepSeek until 5 under, then Helium\n5-hour +10% left, DeepSeek until it resets in 2h\n/);
  assert.match(text, /\nworker +DeepSeek max; Opus 5\.5 back in 3h\n/);
  assert.match(text, /\nLast switch  .+, subagent\n +Helium to DeepSeek, 5-hour limit was under 20%\n/);
});

test("/tiers says when the reading is missing or old", async () => {
  const pi = load();
  setQuota({});
  assert.match(await pi.tiers(""), /^Quota +no reading yet/);
  setReading({ week: 0.9 });
  setQuota({ ...readJson(quotaFile), readAt: Date.now() - 45 * 60_000, error: "no answer in 30 seconds" });
  assert.match(await pi.tiers(""), /^Quota check  failed: no answer in 30 seconds\n[^]+\nRead +45 min ago, so DeepSeek for now\n/);
});
