// Scans a directory tree for TODO and FIXME comments with ripgrep, for the /todos slash command.
import { createInterface } from "node:readline";
import { spawn } from "child_process";
import { ensureTool } from "../utils/tools-manager.ts";
import { decodeRgText } from "./tools/grep.ts";
import { truncateLine } from "./tools/truncate.ts";

export interface TodoItem {
	kind: "TODO" | "FIXME";
	line: number;
	/** The comment text from the marker onward, e.g. `TODO: handle errors`. */
	text: string;
}

export interface TodoFile {
	/** Path relative to the scanned directory, with `/` separators. */
	path: string;
	items: TodoItem[];
}

export type TodoScanResult =
	| { kind: "found"; files: TodoFile[]; total: number; limited: boolean }
	| { kind: "none" }
	| { kind: "unavailable"; message: string };

/** Maximum number of comments reported; further matches only set `limited`. */
export const TODO_SCAN_LIMIT = 500;

// A comment opener (`//`, `/*`, `*`, `#`, `<!--`, `--`, `;`, `%`) followed by the marker as a whole word.
// Requiring the opener skips identifiers and string literals such as `const TODO = 1`.
const TODO_PATTERN = String.raw`(//|/\*|\*|#|<!--|--|;|%).*\b(TODO|FIXME)\b`;
const TODO_TEXT = /(?:\/\/|\/\*|\*|#|<!--|--|;|%).*?\b((TODO|FIXME)\b.*)$/;

/**
 * Finds TODO and FIXME comments under `cwd`, respecting .gitignore (also outside a git repository).
 * Files are sorted by path and items by line. Throws when ripgrep fails or the scan is aborted.
 */
export async function scanTodos(cwd: string, signal?: AbortSignal): Promise<TodoScanResult> {
	const rgPath = await ensureTool("rg");
	if (!rgPath) {
		return { kind: "unavailable", message: "ripgrep (rg) is not available and could not be downloaded" };
	}
	const filesByPath = new Map<string, TodoItem[]>();
	let total = 0;
	let limited = false;
	await runRipgrep(rgPath, cwd, signal, (filePath, lineNumber, lineText) => {
		const match = TODO_TEXT.exec(lineText.replace(/\r?\n?$/, ""));
		if (!match) return true;
		if (total >= TODO_SCAN_LIMIT) {
			limited = true;
			return false;
		}
		total++;
		const item: TodoItem = {
			kind: match[2] === "FIXME" ? "FIXME" : "TODO",
			line: lineNumber,
			text: truncateLine(match[1].trimEnd()).text,
		};
		const items = filesByPath.get(filePath);
		if (items) items.push(item);
		else filesByPath.set(filePath, [item]);
		return true;
	});
	if (total === 0) return { kind: "none" };
	const files = [...filesByPath]
		.map(([filePath, items]) => ({ path: filePath, items: items.sort((a, b) => a.line - b.line) }))
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return { kind: "found", files, total, limited };
}

/** Runs ripgrep in `cwd` and reports each matching line; `onMatch` returns false to stop the search early. */
function runRipgrep(
	rgPath: string,
	cwd: string,
	signal: AbortSignal | undefined,
	onMatch: (filePath: string, lineNumber: number, lineText: string) => boolean,
): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("Operation aborted"));
			return;
		}
		// --no-config: results must not depend on ambient user config. --no-require-git applies .gitignore
		// outside a git repository too. --hidden finds dotfiles; .git itself is excluded. node_modules and
		// dist are skipped even when not gitignored, since they hold dependency and build output.
		const args = [
			"--no-config",
			"--json",
			"--line-number",
			"--color=never",
			"--hidden",
			"--no-require-git",
			"--glob",
			"!.git",
			"--glob",
			"!node_modules",
			"--glob",
			"!dist",
			"-e",
			TODO_PATTERN,
			"--",
			".",
		];
		const child = spawn(rgPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
		const rl = createInterface({ input: child.stdout });
		let stderr = "";
		let aborted = false;
		let stoppedEarly = false;
		const stop = () => {
			if (!child.killed) child.kill();
		};
		const onAbort = () => {
			aborted = true;
			stop();
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString();
		});
		rl.on("line", (line) => {
			if (stoppedEarly || !line.trim()) return;
			const event = parseRgEvent(line);
			if (!event) return;
			if (!onMatch(event.path, event.lineNumber, event.lineText)) {
				stoppedEarly = true;
				stop();
			}
		});
		child.on("error", (error) => {
			rl.close();
			signal?.removeEventListener("abort", onAbort);
			reject(new Error(`Failed to run ripgrep: ${error.message}`));
		});
		child.on("close", (code) => {
			rl.close();
			signal?.removeEventListener("abort", onAbort);
			if (aborted) {
				reject(new Error("Operation aborted"));
			} else if (!stoppedEarly && code !== 0 && code !== 1) {
				reject(new Error(stderr.trim() || `ripgrep exited with code ${code}`));
			} else {
				resolve();
			}
		});
	});
}

interface RgMatchEvent {
	path: string;
	lineNumber: number;
	lineText: string;
}

interface RgJsonEvent {
	type?: string;
	data?: {
		path?: { text?: string; bytes?: string };
		lines?: { text?: string; bytes?: string };
		line_number?: number;
	};
}

// ripgrep's JSON output is a wire format, so it is checked here.
function parseRgEvent(line: string): RgMatchEvent | undefined {
	let event: RgJsonEvent;
	try {
		event = JSON.parse(line) as RgJsonEvent;
	} catch {
		return undefined;
	}
	if (event.type !== "match") return undefined;
	const filePath = decodeRgText(event.data?.path);
	const lineNumber = event.data?.line_number;
	if (!filePath || typeof lineNumber !== "number") return undefined;
	return {
		path: filePath.replace(/^(?:\.[\\/])+/, "").replace(/\\/g, "/"),
		lineNumber,
		lineText: decodeRgText(event.data?.lines),
	};
}
