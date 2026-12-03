// Scans a workspace for TODO and FIXME markers through the grep tool's ripgrep search.

import { createGrepTool } from "./tools/grep.ts";

export interface TodoMatch {
	/** Path relative to the scanned directory, with forward slashes. */
	file: string;
	line: number;
	/** The text of the matching line, without its line terminator. */
	text: string;
}

export interface TodoScanResult {
	matches: TodoMatch[];
	/** True when more markers exist than `MAX_TODO_MATCHES`. */
	limitReached: boolean;
}

export const MAX_TODO_MATCHES = 500;

const TODO_PATTERN = "\\b(TODO|FIXME)\\b";

// The grep tool searches hidden files, and ripgrep does not skip `.git` then. `node_modules` is
// excluded for workspaces that are not git repositories and so have no .gitignore to apply.
const EXCLUDE_GLOB = "!{.git,node_modules}";

// The grep tool prints a match as `path:line: text`.
const MATCH_LINE = /^(.+?):(\d+): (.*)$/;

/** Lists the TODO and FIXME markers under `cwd`, skipping ignored paths. Rejects if ripgrep is unavailable. */
export async function scanTodos(cwd: string, signal?: AbortSignal): Promise<TodoScanResult> {
	const grep = createGrepTool(cwd);
	const result = await grep.execute(
		"todo-scan",
		{ pattern: TODO_PATTERN, glob: EXCLUDE_GLOB, limit: MAX_TODO_MATCHES },
		signal,
	);

	const matches: TodoMatch[] = [];
	for (const block of result.content) {
		if (block.type !== "text") continue;
		for (const row of block.text.split("\n")) {
			const parsed = MATCH_LINE.exec(row);
			if (parsed) matches.push({ file: parsed[1], line: Number(parsed[2]), text: parsed[3] });
		}
	}
	return { matches, limitReached: result.details?.matchLimitReached !== undefined };
}
