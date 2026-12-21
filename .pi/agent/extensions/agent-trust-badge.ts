// Displays a trust-level badge in pi's TUI status bar and reports `$trust`
// metadata to Herdr (`pane.report_metadata`) so host-admin sessions and sandboxed OpenShell
// role sessions are immediately distinguishable at a glance.
import net from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const HERDR_ENV = process.env.HERDR_ENV;
const HERDR_SOCKET = process.env.HERDR_SOCKET_PATH;
const HERDR_PANE_ID = process.env.HERDR_PANE_ID;
const PROJECTS_ROOT = process.env.PI_PROJECTS_DIR || path.join(homedir(), ".pi", "agent", "pi-projects");

interface TrustInfo {
	kind: "role" | "admin-project" | "admin";
	label: string;
	herdrTokens: Record<string, string>;
	themeColor: "success" | "warning" | "error";
}

function detectProjectFromCwd(cwd: string): string | undefined {
	const rel = path.relative(PROJECTS_ROOT, path.resolve(cwd));
	if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
	const first = rel.split(path.sep)[0];
	return first && !first.startsWith(".") ? first : undefined;
}

function classifyTrust(cwd: string): TrustInfo {
	const roleId = process.env.AGENT_ROLE || process.env.PI_ROLE;
	const isSandbox =
		process.env.AGENT_SANDBOX === "openshell" ||
		process.env.PI_WEB_SANDBOX === "1" ||
		Boolean(roleId);

	if (isSandbox) {
		const shortRole = (roleId || "sandbox").split("/").pop() || "sandbox";
		return {
			kind: "role",
			label: `🔒 role:${shortRole} (openshell)`,
			herdrTokens: { trust: "role", prefix: "🔒", session: shortRole },
			themeColor: "success",
		};
	}

	const project = detectProjectFromCwd(cwd);
	if (project) {
		return {
			kind: "admin-project",
			label: `⚡ admin (host) · ${project}`,
			herdrTokens: { trust: "admin" },
			themeColor: "warning",
		};
	}

	return {
		kind: "admin",
		label: "⚡ admin (host)",
		herdrTokens: { trust: "admin" },
		themeColor: "error",
	};
}

let seq = Date.now() * 1000;

function reportHerdrTrust(tokens: Record<string, string>): void {
	if (HERDR_ENV !== "1" || !HERDR_SOCKET || !HERDR_PANE_ID) return;
	const endpoint =
		process.platform === "win32" ? `\\\\.\\pipe\\${HERDR_SOCKET}` : HERDR_SOCKET;
	const req = {
		id: `agent-trust:${Date.now()}:${Math.random().toString(36).slice(2)}`,
		method: "pane.report_metadata",
		params: {
			pane_id: HERDR_PANE_ID,
			source: "custom:agent-trust",
			tokens,
			seq: ++seq,
		},
	};
	try {
		const socket = net.createConnection(endpoint);
		const timer = setTimeout(() => socket.destroy(), 600);
		timer.unref?.();
		socket.on("error", () => {
			clearTimeout(timer);
			socket.destroy();
		});
		socket.on("connect", () => {
			socket.write(`${JSON.stringify(req)}\n`);
		});
		socket.on("data", () => {
			clearTimeout(timer);
			socket.destroy();
		});
	} catch (err) {
		// Best-effort Herdr metadata report; ignore unavailable socket errors.
		void err;
	}
}

export default function (pi: ExtensionAPI) {
	function update(ctx: ExtensionContext) {
		const info = classifyTrust(ctx.cwd || process.cwd());
		if (ctx.hasUI) {
			const styled = ctx.ui.theme?.fg ? ctx.ui.theme.fg(info.themeColor, info.label) : info.label;
			ctx.ui.setStatus("agent-trust", styled);
			reportHerdrTrust(info.herdrTokens);
		}
	}

	pi.on("session_start", (_e, ctx) => update(ctx));
	pi.on("session_switch", (_e, ctx) => update(ctx));
}
