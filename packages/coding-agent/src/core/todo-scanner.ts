// Finds TODO/FIXME/XXX/HACK markers in a working directory for the /todos command.
import { createGrepTool } from "./tools/grep.ts";

export const TODO_MARKERS = ["TODO", "FIXME", "XXX", "HACK"] as const;

export type TodoMarker = (typeof TODO_MARKERS)[number];

export interface TodoItem {
	/** Path relative to the scanned directory, with forward slashes. */
	file: string;
	/** 1-based line number. */
	line: number;
	marker: TodoMarker;
	/** The text after the marker, or the whole line when nothing follows it. */
	text: string;
}

export interface TodoGroup {
	file: string;
	items: TodoItem[];
}

export interface TodoScanResult {
	items: TodoItem[];
	/** Set when the grep tool cut the results off (match or byte limit). */
	notice: string | undefined;
}

const TODO_PATTERN = `\\b(${TODO_MARKERS.join("|")})\\b`;
const TODO_LIMIT = 500;
// The grep tool passes --hidden, which would otherwise search inside .git.
const EXCLUDE_GIT_DIR_GLOB = "!.git";

// The grep tool prints matches as `path:line: text`; the lazy path stops at the first `:<digits>: `.
const GREP_MATCH_LINE = /^(.+?):(\d+): (.*)$/;
const MARKER_IN_LINE = new RegExp(`${TODO_PATTERN}(?:\\([^)]*\\))?:?\\s*(.*)$`);
const GREP_NOTICE = /\n\n\[([^\n]*)\]$/;

/** Runs the grep tool (ripgrep, honoring .gitignore) over cwd and returns every marker it finds. */
export async function scanTodos(cwd: string, signal?: AbortSignal): Promise<TodoScanResult> {
	const grep = createGrepTool(cwd);
	const result = await grep.execute(
		"todos",
		{ pattern: TODO_PATTERN, glob: EXCLUDE_GIT_DIR_GLOB, limit: TODO_LIMIT },
		signal,
	);
	const first = result.content[0];
	return parseGrepOutput(first?.type === "text" ? first.text : "");
}

/** Parses grep tool output (`path:line: text` rows, optionally followed by a `[notice]`) into todo items. */
export function parseGrepOutput(output: string): TodoScanResult {
	const noticeMatch = GREP_NOTICE.exec(output);
	const body = noticeMatch ? output.slice(0, noticeMatch.index) : output;
	const items: TodoItem[] = [];
	for (const row of body.split("\n")) {
		const rowMatch = GREP_MATCH_LINE.exec(row);
		if (!rowMatch) continue;
		const lineText = rowMatch[3].trim();
		const markerMatch = MARKER_IN_LINE.exec(lineText);
		if (!markerMatch) continue;
		items.push({
			file: rowMatch[1],
			line: Number(rowMatch[2]),
			marker: markerMatch[1] as TodoMarker, // MARKER_IN_LINE only captures names from TODO_MARKERS
			text: markerMatch[2].trim() || lineText,
		});
	}
	return { items, notice: noticeMatch?.[1] };
}

/** Groups items by file, ordered by file name, and each file's items by line number. */
export function groupTodosByFile(items: readonly TodoItem[]): TodoGroup[] {
	const byFile = new Map<string, TodoItem[]>();
	for (const item of items) {
		const group = byFile.get(item.file);
		if (group) group.push(item);
		else byFile.set(item.file, [item]);
	}
	return [...byFile.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([file, fileItems]) => ({ file, items: fileItems.sort((a, b) => a.line - b.line) }));
}
