import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanTodos, TODO_SCAN_LIMIT } from "../src/core/todo-scanner.ts";

// The scanner shells out to ripgrep through the grep tool; without rg the cases below cannot run.
const hasRipgrep = spawnSync("rg", ["--version"], { stdio: "ignore" }).error === undefined;

describe.skipIf(!hasRipgrep)("scanTodos", () => {
	let cwd: string;

	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "pi-todo-scanner-"));
		// ripgrep applies .gitignore only inside a git repository.
		mkdirSync(join(cwd, ".git"));
	});

	afterEach(() => {
		rmSync(cwd, { recursive: true, force: true });
	});

	it("finds TODO, FIXME, HACK and XXX markers with file and line", async () => {
		mkdirSync(join(cwd, "src"));
		writeFileSync(join(cwd, "src", "a.ts"), "const a = 1;\n// TODO: handle errors\n// FIXME broken\n");
		writeFileSync(join(cwd, "b.txt"), "ok\nok\n# HACK around the cache\nXXX remove me\n");

		const result = await scanTodos(cwd);

		expect(result.kind).toBe("found");
		if (result.kind !== "found") return;
		expect(result.limitReached).toBe(false);
		const sorted = [...result.matches].sort((x, y) => `${x.file}:${x.line}`.localeCompare(`${y.file}:${y.line}`));
		expect(sorted).toEqual([
			{ file: "b.txt", line: 3, text: "# HACK around the cache" },
			{ file: "b.txt", line: 4, text: "XXX remove me" },
			{ file: "src/a.ts", line: 2, text: "// TODO: handle errors" },
			{ file: "src/a.ts", line: 3, text: "// FIXME broken" },
		]);
	});

	it("matches whole words only", async () => {
		writeFileSync(join(cwd, "words.txt"), "TODOS are plural\nMAXXXIMUM\nlowercase todo\n");

		expect(await scanTodos(cwd)).toEqual({ kind: "empty" });
	});

	it("skips files ignored by .gitignore and the .git directory", async () => {
		writeFileSync(join(cwd, ".gitignore"), "ignored.txt\nbuild/\n");
		writeFileSync(join(cwd, "ignored.txt"), "TODO ignored file\n");
		mkdirSync(join(cwd, "build"));
		writeFileSync(join(cwd, "build", "out.js"), "// TODO ignored directory\n");
		writeFileSync(join(cwd, ".git", "COMMIT_EDITMSG"), "TODO inside .git\n");
		writeFileSync(join(cwd, "kept.txt"), "TODO kept\n");

		const result = await scanTodos(cwd);

		expect(result).toEqual({
			kind: "found",
			matches: [{ file: "kept.txt", line: 1, text: "TODO kept" }],
			limitReached: false,
		});
	});

	it("returns the empty result when there are no markers", async () => {
		writeFileSync(join(cwd, "clean.ts"), "export const clean = true;\n");

		expect(await scanTodos(cwd)).toEqual({ kind: "empty" });
	});

	it("reports when the match limit cut the results off", async () => {
		const lines = Array.from({ length: TODO_SCAN_LIMIT + 5 }, (_, i) => `// TODO item ${i}`);
		writeFileSync(join(cwd, "many.ts"), `${lines.join("\n")}\n`);

		const result = await scanTodos(cwd);

		expect(result.kind).toBe("found");
		if (result.kind !== "found") return;
		expect(result.matches).toHaveLength(TODO_SCAN_LIMIT);
		expect(result.limitReached).toBe(true);
	});

	it("returns an error result when the directory does not exist", async () => {
		const result = await scanTodos(join(cwd, "missing"));

		expect(result.kind).toBe("error");
	});
});
