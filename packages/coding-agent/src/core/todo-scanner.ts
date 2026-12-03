// Scans a working directory for TODO, FIXME, HACK and XXX markers through the grep tool (ripgrep).
import { createGrepTool } from "./tools/grep.ts";

export interface TodoMatch {
	/** Path relative to the scanned directory, with forward slashes. */
	file: string;
	/** 1-based line number. */
	line: number;
	/** The matching line, without its line terminator. */
	text: string;
}

export type TodoScanResult =
	| { kind: "found"; matches: readonly TodoMatch[]; limitReached: boolean }
	| { kind: "empty" }
	| { kind: "error"; message: string };

/** Most matches a scan returns; more are reported through `limitReached`. */
export const TODO_SCAN_LIMIT = 200;

const TODO_PATTERN = "\\b(?:TODO|FIXME|HACK|XXX)\\b";

// The grep tool prints a match as "<path>:<line>: <text>". The path is the shortest prefix before a ":<digits>: ".
const MATCH_LINE = /^(.+?):(\d+): (.*)$/;

// The grep tool appends its notices ("[N matches limit reached...]") after a blank line.
const NOTICE_SEPARATOR = "\n\n[";

/** Lists the TODO-style markers under `cwd`, skipping files ignored by .gitignore and the .git directory. */
export async function scanTodos(cwd: string, signal?: AbortSignal): Promise<TodoScanResult> {
	const grep = createGrepTool(cwd);
	let output: string;
	let limitReached: boolean;
	try {
		const result = await grep.execute(
			"todo-scan",
			{ pattern: TODO_PATTERN, glob: "!.git/**", limit: TODO_SCAN_LIMIT },
			signal,
		);
		output = result.content.map((block) => (block.type === "text" ? block.text : "")).join("");
		limitReached = result.details?.matchLimitReached !== undefined || result.details?.truncation?.truncated === true;
	} catch (error) {
		return { kind: "error", message: error instanceof Error ? error.message : String(error) };
	}

	const matches = parseMatches(output);
	if (matches.length === 0) return { kind: "empty" };
	return { kind: "found", matches, limitReached };
}

function parseMatches(output: string): TodoMatch[] {
	const noticeStart = output.indexOf(NOTICE_SEPARATOR);
	const body = noticeStart === -1 ? output : output.slice(0, noticeStart);
	const matches: TodoMatch[] = [];
	for (const row of body.split("\n")) {
		const parsed = MATCH_LINE.exec(row);
		if (parsed) matches.push({ file: parsed[1], line: Number(parsed[2]), text: parsed[3].trim() });
	}
	return matches;
}
