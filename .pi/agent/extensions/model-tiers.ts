// Virtual models tier/advisor, tier/subagent and tier/notary: each tries its models in order
// and skips a model for a while after it hits a rate limit or quota error.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Level = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
const TIERS: Record<string, [string, Level][]> = {
  // Provider priority: google-ai-ultra -> antigravity -> anthropic -> openai-codex.
  // Cheap Gemini tiers use gemini-helium (falling back to antigravity/gemini-4-hydrogen until agy lists helium).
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

// Shared by every pi process and subagent on this machine, so one 429 moves all of them along.
const COOLDOWN_FILE = join(homedir(), ".pi/agent/model-tiers-cooldown.json");
const LIMITED = /429|rate.?limit|quota|usage limit|insufficient|billing|exhausted|overloaded|529/i;

const readCooldowns = (): Record<string, number> => {
  try { return JSON.parse(readFileSync(COOLDOWN_FILE, "utf8")); } catch { return {}; }
};
const coolDown = (key: string, error = "") => {
  const all = readCooldowns();
  all[key] = Date.now() + (LIMITED.test(error) ? 30 : 2) * 60_000;
  mkdirSync(dirname(COOLDOWN_FILE), { recursive: true });
  writeFileSync(COOLDOWN_FILE, JSON.stringify(all));
};
const keyOf = (m: { provider: string; id: string }) => `${m.provider}/${m.id}`;
const isTierModel = (key: string) => Object.values(TIERS).some((t) => t.some(([k]) => k === key));

export default function (pi: ExtensionAPI) {
  for (const [id, order] of Object.entries(TIERS)) {
    pi.registerVirtualModel({
      provider: "tier",
      id,
      name: `tier ${id}`,
      contextWindow: 272_000,
      route(request: any, ctx: any) {
        if (request.reason === "retry" && request.failed) coolDown(keyOf(request.failed.model), request.failed.message?.errorMessage);
        const cooldowns = readCooldowns();
        const usable = order
          .map(([key, level]) => ({ key, level, model: ctx.modelRegistry.find(...(key.split("/") as [string, string])) }))
          .filter((c) => c.model && ctx.modelRegistry.hasConfiguredAuth?.(c.model) !== false);
        if (usable.length === 0) throw new Error(`tier/${id}: none of its models are available`);
        const ready = usable.filter((c) => !(cooldowns[c.key] > Date.now()));
        // Tool follow-ups stay on the model that answered, which keeps its prompt cache.
        const previous = request.reason === "continuation" && request.previous && ready.find((c) => c.key === keyOf(request.previous.model));
        // All cooling down: try the one whose cooldown ends first.
        const pick = previous || ready[0] || usable.sort((a, b) => cooldowns[a.key] - cooldowns[b.key])[0];
        return { model: pick.model, thinkingLevel: pick.level };
      },
    } as any);
  }

  // Errors pi does not retry (hard quota) never reach route(); note them for the next request.
  pi.on("message_end", (event: any) => {
    const m = event.message;
    if (m?.role === "assistant" && m.stopReason === "error" && LIMITED.test(m.errorMessage ?? "")) {
      const key = `${m.provider}/${m.model}`;
      if (isTierModel(key)) coolDown(key, m.errorMessage);
    }
  });
}
