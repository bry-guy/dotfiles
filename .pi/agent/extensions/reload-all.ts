import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const TRIGGER_BASENAME = "reload-all.trigger";

function getTriggerPaths(): { stateDir: string; triggerFile: string } {
	const stateHome = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
	const stateDir = path.join(stateHome, "pi");
	return { stateDir, triggerFile: path.join(stateDir, TRIGGER_BASENAME) };
}

function readTriggerToken(triggerFile: string): string | undefined {
	try {
		const stat = fs.statSync(triggerFile);
		const content = fs.readFileSync(triggerFile, "utf8").trim();
		return `${stat.mtimeMs}:${content}`;
	} catch {
		return undefined;
	}
}

function writeTrigger(stateDir: string, triggerFile: string): void {
	fs.mkdirSync(stateDir, { recursive: true });
	const nonce = `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}\n`;
	const tmpFile = path.join(stateDir, `${TRIGGER_BASENAME}.${process.pid}.${Date.now()}.tmp`);
	fs.writeFileSync(tmpFile, nonce, "utf8");
	fs.renameSync(tmpFile, triggerFile);
}

export default function (pi: ExtensionAPI) {
	const { stateDir, triggerFile } = getTriggerPaths();

	let watcher: fs.FSWatcher | undefined;
	let debounceTimer: ReturnType<typeof setTimeout> | undefined;
	let activeCtx: ExtensionContext | undefined;
	let lastSeenToken: string | undefined;
	let reloadRequested = false;
	let reloadDispatched = false;
	let stopped = false;

	function stopWatcher(): void {
		stopped = true;
		if (debounceTimer) {
			clearTimeout(debounceTimer);
			debounceTimer = undefined;
		}
		if (watcher) {
			try {
				watcher.close();
			} catch {
				// Ignore close errors during shutdown
			}
			watcher = undefined;
		}
	}

	function triggerSelfReload(): void {
		if (reloadDispatched) return;
		reloadDispatched = true;
		stopWatcher();
		pi.sendUserMessage("/_reload-self", { expandPromptTemplates: true });
	}

	function checkTrigger(): void {
		if (stopped || reloadDispatched || !activeCtx) return;
		const token = readTriggerToken(triggerFile);
		if (!token || token === lastSeenToken) return;
		lastSeenToken = token;

		if (activeCtx.isIdle() && !activeCtx.hasPendingMessages()) {
			triggerSelfReload();
			return;
		}

		if (!reloadRequested) {
			reloadRequested = true;
			activeCtx.ui.notify("Reload-all queued — will reload when turn finishes", "info");
		}
	}

	function startWatcher(): void {
		stopWatcher();
		stopped = false;
		lastSeenToken = readTriggerToken(triggerFile);

		try {
			fs.mkdirSync(stateDir, { recursive: true });
			// Watch the directory rather than the file so atomic rename writes and initial creation both fire.
			watcher = fs.watch(stateDir, (_eventType, filename) => {
				if (stopped) return;
				if (filename && filename.toString() !== TRIGGER_BASENAME) return;
				if (debounceTimer) clearTimeout(debounceTimer);
				debounceTimer = setTimeout(() => {
					debounceTimer = undefined;
					checkTrigger();
				}, 50);
				debounceTimer.unref?.();
			});
			watcher.on("error", () => {
				stopWatcher();
			});
			watcher.unref?.();
		} catch {
			stopWatcher();
		}
	}

	pi.registerCommand("reload-all", {
		description: "Reload extensions, skills, prompts, themes, and context files in all running Pi sessions",
		handler: async (_args, ctx) => {
			// Stop watching before writing so this session does not queue a second reload for itself.
			stopWatcher();
			try {
				writeTrigger(stateDir, triggerFile);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				ctx.ui.notify(`Failed to write reload-all trigger: ${message}`, "error");
				return;
			}
			await ctx.reload();
			return;
		},
	});

	pi.registerCommand("_reload-self", {
		description: "Internal: reload this session when signaled by /reload-all",
		handler: async (_args, ctx) => {
			stopWatcher();
			await ctx.reload();
			return;
		},
	});

	pi.on("session_start", (_event, ctx) => {
		// Only watch in long-lived interactive/RPC sessions, not one-shot print/json subagent runs.
		if (!ctx.hasUI) return;
		activeCtx = ctx;
		reloadRequested = false;
		reloadDispatched = false;
		startWatcher();
	});

	pi.on("agent_settled", (_event, ctx) => {
		if (!reloadRequested || reloadDispatched) return;
		if (!ctx.isIdle() || ctx.hasPendingMessages()) return;
		reloadRequested = false;
		triggerSelfReload();
	});

	pi.on("session_shutdown", () => {
		activeCtx = undefined;
		reloadRequested = false;
		stopWatcher();
	});
}
