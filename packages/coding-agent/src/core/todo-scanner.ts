// Finds TODO, FIXME, HACK and XXX markers in a working tree through ripgrep, for the /todos command.

import { createInterface } from "node:readline";
import { spawnProcess } from "../utils/child-process.ts";
import { ensureTool } from "../utils/tools-manager.ts";
import { decodeRgText } from "./tools/grep.ts";
import { truncateLine } from "./tools/truncate.ts";

const TODO_TAGS = ["TODO", "FIXME", "HACK", "XXX"] as const;

export type TodoTag = (typeof TODO_TAGS)[number];

export interface TodoItem {
	/** Path relative to the scanned directory, with forward slashes. */
	file: string;
	/** 1-based line number. */
	line: number;
	tag: TodoTag;
	/** The text after the marker, without a leading colon or `(owner)`. Empty when the marker stands alone. */
	text: string;
}

export interface TodoScanResult {
	items: TodoItem[];
	/** True when more markers exist than `limit`; `items` holds the first ones in path order. */
	limitReached: boolean;
}

export interface TodoFileGroup {
	file: string;
	items: TodoItem[];
}

export const DEFAULT_TODO_LIMIT = 500;

const TAG_ALTERNATION = TODO_TAGS.join("|");
const MARKER_REGEX = new RegExp(`\\b(${TAG_ALTERNATION})\\b(?:\\([^)]*\\))?:?\\s*(.*)$`);
const COMMENT_CLOSER_REGEX = /\s*(?:\*\/|-->)\s*$/;

interface RgText {
	text?: string;
	bytes?: string;
}

interface RgEvent {
	type: string;
	data: { path?: RgText; line_number?: number; lines?: RgText };
}

/** Scans `cwd` for TODO markers, skipping files that .gitignore excludes and the .git directory. */
export async function scanTodos(cwd: string, limit: number = DEFAULT_TODO_LIMIT): Promise<TodoScanResult> {
	const rgPath = await ensureTool("rg");
	if (!rgPath) {
		throw new Error("ripgrep (rg) is not available and could not be downloaded");
	}

	// --no-config: results must not depend on ambient RIPGREP_CONFIG_PATH, as in the grep tool.
	// --no-require-git: honor .gitignore also in a directory that is not (yet) a git repository.
	// --sort path: single-threaded and deterministic, so the limit keeps the same markers every run.
	const args = [
		"--no-config",
		"--json",
		"--line-number",
		"--color=never",
		"--hidden",
		"--no-require-git",
		"--sort",
		"path",
		"--glob",
		"!.git",
		"--",
		`\\b(${TAG_ALTERNATION})\\b`,
		".",
	];
	const child = spawnProcess(rgPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });

	return new Promise((resolve, reject) => {
		const items: TodoItem[] = [];
		const rl = createInterface({ input: child.stdout });
		let stderr = "";
		let limitReached = false;

		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString();
		});
		rl.on("line", (line) => {
			if (limitReached) return;
			const item = parseRgLine(line);
			if (!item) return;
			// Only a match beyond the limit proves that results were cut off.
			if (items.length >= limit) {
				limitReached = true;
				child.kill();
				return;
			}
			items.push(item);
		});
		child.on("error", (error) => {
			rl.close();
			reject(new Error(`Failed to run ripgrep: ${error.message}`));
		});
		child.on("close", (code) => {
			rl.close();
			// Exit 1 means no match. After our own kill the exit code carries no information.
			if (!limitReached && code !== 0 && code !== 1) {
				reject(new Error(stderr.trim() || `ripgrep exited with code ${code}`));
				return;
			}
			resolve({ items, limitReached });
		});
	});
}

/** Groups items by file, keeping the order of first appearance. */
export function groupTodosByFile(items: readonly TodoItem[]): TodoFileGroup[] {
	const groups = new Map<string, TodoFileGroup>();
	for (const item of items) {
		const group = groups.get(item.file);
		if (group) {
			group.items.push(item);
		} else {
			groups.set(item.file, { file: item.file, items: [item] });
		}
	}
	return [...groups.values()];
}

function parseRgLine(line: string): TodoItem | undefined {
	// Trust boundary: the line is JSON from the ripgrep child process.
	let event: RgEvent;
	try {
		event = JSON.parse(line) as RgEvent;
	} catch {
		return undefined;
	}
	if (event.type !== "match") return undefined;

	const file = decodeRgText(event.data.path)
		.replace(/^\.[\\/]/, "")
		.replace(/\\/g, "/");
	const lineNumber = event.data.line_number;
	const marker = MARKER_REGEX.exec(decodeRgText(event.data.lines).replace(/\r?\n$/, ""));
	if (!file || lineNumber === undefined || !marker) return undefined;

	const text = truncateLine(marker[2].replace(COMMENT_CLOSER_REGEX, "").trim()).text;
	// The cast holds because MARKER_REGEX captures only the tags in TODO_TAGS.
	return { file, line: lineNumber, tag: marker[1] as TodoTag, text };
}
