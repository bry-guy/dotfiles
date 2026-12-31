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
const { addUse, budgetOf, default: extension, forecastFrom, nextQuota, paceOf, parseUsage } = await import("../extensions/model-tiers.ts");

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
    async tiers(args = "") {
      await commands.tiers.handler(args, { modelRegistry, ui: { notify() {} } });
      return entries.at(-1).lines.map((l: any[]) => l.map(([, t]) => t).join("")).join("\n") as string;
    },
  };
}

const quotaFile = join(DIR, "model-tiers-quota.json");
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const setQuota = (q: object) => writeFileSync(quotaFile, JSON.stringify({ triedAt: Date.now(), ...q }));
const NONE = { main: 0, paced: 0 };
/** A week in which main and the agents each used this much of the Gemini quota a day. */
const history = (main = 10, paced = 0, claude = 0, now = Date.now()): any => ({
  since: now - 8 * DAY,
  hours: Array.from({ length: 7 * 24 }, (_, i) => ({ at: now - (7 * 24 - 1 - i) * HOUR, main: main / 24, paced: paced / 24, claude: claude / 24 })),
});
/** With main at 10% a day and a week to go, main needs 70%. */
const setReading = (r: Parameters<typeof usage>[0], h = history()) => setQuota(nextQuota(undefined, h, parseUsage(usage(r)), NONE).quota);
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

test("a drop is split by what each side's requests cost, and waits for a long job to report", () => {
  const now = Date.now();
  let h = addUse(undefined, 4, 0, { main: 3, paced: 1 }, now);
  assert.deepEqual([h.hours[0].main, h.hours[0].paced], [3, 1]);
  h = addUse(h, 2, 0, NONE, now + 60_000); // Someone is using it, but no request has ended.
  assert.equal(h.hours[0].main, 3);
  h = addUse(h, 2, 0, { main: 0, paced: 5 }, now + 120_000);
  assert.equal(h.hours.reduce((t, x) => t + x.paced, 0), 5);
  // Nothing ran here for over an hour: another machine, which counts as main's.
  h = addUse(addUse(h, 1, 0, NONE, now + 3 * HOUR), 1, 0, NONE, now + 5 * HOUR);
  assert.equal(h.hours.reduce((t, x) => t + x.main, 0), 5);
});

test("main's forecast follows its use, and starts from a guess", () => {
  const now = Date.now();
  assert.equal(Math.round(forecastFrom(history(8), now).mainPerDay), 8);
  assert.equal(forecastFrom({ since: now, hours: [] }, now).mainPerDay, 10);
  const idleNight = history(8);
  assert.ok(forecastFrom(idleNight, now + 10 * HOUR).mainPerDay > 7);
  const oddDay = history(8);
  for (const x of oddDay.hours.slice(24, 48)) x.main *= 4; // Five days ago, so only the week's average sees it.
  assert.ok(forecastFrom(oddDay, now).mainPerDay < 12);
  const pickedUp = history(2);
  for (const x of pickedUp.hours.slice(-48)) x.main = 16 / 24;
  assert.ok(forecastFrom(pickedUp, now).mainPerDay > 11);
});

test("another plan starts main's history over; a regular reset keeps it", () => {
  const now = Date.now();
  const first = nextQuota(undefined, history(20), parseUsage(usage({ week: 0.2, weekReset: 2 * DAY }, now), now), NONE, now);
  assert.equal(first.quota.saving, true);
  const upgraded = nextQuota(first.quota, first.history, parseUsage(usage({ week: 0.8, weekReset: 2 * DAY }, now), now), NONE, now + 60_000);
  assert.equal(upgraded.quota.forecast!.mainPerDay, 10);
  assert.equal(upgraded.quota.saving, false);
  const later = now + 2 * DAY + HOUR;
  const nextWeek = nextQuota(first.quota, first.history, parseUsage(usage({ week: 0.97, weekReset: 7 * DAY - HOUR }, later), later), NONE, later);
  assert.ok(nextWeek.quota.forecast!.mainPerDay > 14);
});

test("under 20% of the 5-hour limit holds until that limit resets", () => {
  const now = Date.now();
  const read = (prev: any, five: number, at: number) => nextQuota(prev, history(1), parseUsage(usage({ week: 0.9, five }, at), at), NONE, at).quota;
  const q = read(undefined, 0.15, now);
  assert.equal(paceOf(q, now).hold, true);
  const recovered = read(q, 0.3, now + HOUR);
  assert.equal(paceOf(recovered, now + HOUR).hold, true);
  assert.equal(paceOf({ ...recovered, readAt: now + 3 * HOUR }, now + 3 * HOUR).hold, false);
});

test("an answer without a weekly limit is an error", () => {
  assert.throws(() => parseUsage('{"command":{"data":{"groups":[]}}}'), /no weekly Gemini limit/);
});

/** Runs simulated weeks of 10-minute steps from a cold start. main: percent wanted per day; workers: per hour. */
function simulate(weeks: number, main: (day: number) => number, workers: (day: number, hour: number) => number) {
  const out = [{ main: 0, workers: 0, deepseek: 0, short: 0, switches: 0, left: 100 }].slice(1);
  let quota: any, h: any, hold = false, t = 0;
  for (let w = 0; w < weeks; w++) {
    const week = { main: 0, workers: 0, deepseek: 0, short: 0, switches: 0, left: 100 };
    for (const end = t + 7 * DAY; t < end; t += HOUR / 6) {
      const day = Math.floor(t / DAY), hour = (t % DAY) / HOUR;
      const wanted = hour >= 9 && hour < 22 ? main(day) / 78 : 0;
      const m = Math.min(wanted, week.left);
      let p = workers(day, hour) / 6;
      if (hold) { week.deepseek += p; p = 0; }
      p = Math.min(p, week.left - m);
      week.left -= m + p; week.main += m; week.workers += p; week.short += wanted - m;
      if (!m && !p && !workers(day, hour)) continue; // Nobody is there to ask for a reading.
      ({ quota, history: h } = nextQuota(quota, h, { gemini: { week: { left: week.left / 100, resetAt: end } } }, { main: m, paced: p }, t));
      if (paceOf(quota, t).hold !== hold) { hold = !hold; week.switches++; }
    }
    out.push(week);
  }
  return out;
}
const workday = (busy: number, weekend: number) => (d: number) => (d % 7 < 5 ? busy : weekend);
const daytime = (n: number) => (_: number, hour: number) => (hour >= 9 && hour < 23 ? n : 0);

test("simulated weeks: main gets what it wants, workers get the rest, and nothing flips back and forth", () => {
  const weeks = {
    steady: simulate(3, workday(9, 5), daytime(1)),
    heavyMain: simulate(3, workday(16, 6), daytime(1)),
    quietMain: simulate(3, workday(2, 1), daytime(1)),
    burst: simulate(3, workday(9, 5), (d) => (d % 7 === 2 || d % 7 === 3 ? 3 : 0)),
    swarm: simulate(3, workday(9, 5), () => 4),
    oddDay: simulate(3, (d) => (d === 8 ? 40 : workday(9, 5)(d)), daytime(1)),
  };
  if (process.env.SHOW_WEEKS) console.table(Object.fromEntries(Object.entries(weeks).flatMap(([name, ws]) =>
    ws.map((w, i) => [`${name} ${i + 1}`, Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Math.round(v)]))]))));
  for (const [name, ws] of Object.entries(weeks)) for (const [i, w] of ws.entries()) {
    assert.ok(w.short < 5, `${name} week ${i + 1}: main was ${w.short.toFixed(1)}% short`);
    assert.ok(w.left < 12, `${name} week ${i + 1}: ${w.left.toFixed(1)}% went unused`);
    assert.ok(w.switches <= 6, `${name} week ${i + 1}: ${w.switches} switches`);
  }
  assert.ok(weeks.quietMain[2].workers > 80);
  assert.ok(weeks.heavyMain[2].workers < 15);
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
  assert.match(events().at(-1).reason, /main is on track to use all of the 50% left/);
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

test("requests note what they'd cost, for main or for the paced tiers", () => {
  const pi = load();
  const m = (tier: string) => pi.session(tier).end(NEON);
  m("main"); m("advisor"); m("subagent");
  pi.session("worker").end(OPUS); // Another quota.
  const lines = readFileSync(join(DIR, "model-tiers-use.jsonl"), "utf8").trim().split("\n").map((l) => Object.keys(JSON.parse(l))[0]);
  assert.deepEqual(lines, ["main", "main", "paced"]);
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
      assert.match(h[1], /^warning: tier\/worker moved from Helium to DeepSeek: main is on track to use all of the 50% left, back by .+, sooner if main uses less\.\ntier\/subagent moved from/);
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
  assert.match(events().find((e) => e.event === "pace").why, /main is on track to use all of the 50% left/);
  assert.equal(readJson(join(DIR, "model-tiers-history.json")).hours.length, 1);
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
  assert.match(await pi.tiers(), /The quota check is failing: unexpected argument: usage\./);
});

test("work machines never start agy and see no quota lines", async () => {
  const pi = load(["google-ai-ultra", "antigravity"]);
  assert.doesNotMatch(await pi.tiers(), /quota/i);
  assert.equal(existsSync(quotaFile), false);
});

const lines = (text: string) => text.split("\n").map((l) => l.trimEnd()).join("\n");

test("/tiers: the workers' budget, then what each tier uses now and next", async () => {
  const pi = load();
  // 3 days to go: main needs 30 of the 44% left, and workers use 7% a day. Opus 5.5 has 2 days left in it.
  setReading({ week: 0.44, weekReset: 3 * DAY, claude: 0.4 }, history(10, 7, 20));
  const text = lines(await pi.tiers());
  assert.match(text, new RegExp(`^Workers can spend about 14% of this week's Gemini quota\\.
44% is left until \\w{3},? .+[AP]M, and main is on track to use 30%\\.

           now        next
main       Neon       Opus 5\\.5
advisor    Opus 5\\.6   Neon
worker     Opus 5\\.5   Helium ~\\w{3}
subagent   Helium     DeepSeek ~\\w{3}$`));
});

test("/tiers once the budget is spent, with a limit hit and DeepSeek's cost", async () => {
  const pi = load();
  setReading({ week: 0.25, weekReset: 3 * DAY, claude: 0 });
  pi.session("worker").end(OPUS, OPUS_OUT);
  pi.session("worker").end(DEEPSEEK, undefined, 1.25);
  pi.session("subagent").end(DEEPSEEK, undefined, 0.5);
  const text = lines(await pi.tiers());
  assert.match(text, /^Workers are off this week's Gemini quota, to save it for main\.\n25% is left until .+, and main is on track to use all of it\.\n\n/);
  assert.match(text, /\nmain +Neon +Opus 5\.5 ~\w{3}\n/); // Main runs out before the reset.
  assert.match(text, /\nworker +DeepSeek +Opus 5\.5 ~\d+.[AP]M\n/);
  assert.match(text, /\nsubagent +DeepSeek +Helium by \w{3}\n/);
  assert.match(text, /\nDeepSeek cost \$1\.75 this month on this machine \(worker \$1\.25, subagent \$0\.50\)$/);
});

test("/tiers says when it's guessing, failing, or missing something", async () => {
  setQuota({});
  assert.match(await load().tiers(), /^The quota hasn't been read yet\./);
  setReading({ week: 0.9 }, { since: Date.now() - 1.5 * DAY, hours: [] });
  assert.match(await load().tiers(), /\nMain's share is partly a guess until Pi has watched it for 3 days \(1 so far\)\.\n/);
  assert.match(lines(await load(["google-ai-ultra", "openrouter"]).tiers()), /\nsubagent +Helium +DeepSeek \(not logged in\)\n?/);
  setQuota({ ...readJson(quotaFile), readAt: Date.now() - 45 * 60_000, error: "no answer in 30 seconds" });
  assert.match(await load().tiers(), /^The quota check is failing: no answer in 30 seconds\.\nWorkers are off the Gemini quota until it works\. The last reading is 45m old:\n/);
});

test("/tiers during a 5-hour hold: a worker on Opus has Helium next, since the hold ends first", async () => {
  setReading({ week: 0.62, weekReset: 3 * DAY, five: 0.12, claude: 0.4 }, history(9, 8, 20));
  const text = lines(await load().tiers());
  assert.match(text, /^Workers are off the Gemini quota until the 5-hour limit resets at /);
  assert.match(text, /\nworker +Opus 5\.5 +Helium ~\w{3}\n/);
  assert.match(text, /\nsubagent +DeepSeek +Helium ~\d+.[AP]M/);
});
