import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { MAX_TODO_MATCHES, scanTodos } from "../src/core/todo-scanner.ts";
import { getToolPath } from "../src/utils/tools-manager.ts";

// The scanner runs ripgrep through the grep tool; without it these tests cannot run.
const hasRipgrep = getToolPath("rg") !== null;

function writeTree(root: string, files: Record<string, string>): void {
	for (const [relativePath, content] of Object.entries(files)) {
		const absolutePath = join(root, relativePath);
		mkdirSync(join(absolutePath, ".."), { recursive: true });
		writeFileSync(absolutePath, content);
	}
}

describe("/todos registration", () => {
	it("is a built-in slash command", () => {
		expect(BUILTIN_SLASH_COMMANDS.some((command) => command.name === "todos")).toBe(true);
	});
});

describe.skipIf(!hasRipgrep)("scanTodos", () => {
	let cwd: string;

	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "pi-todo-scanner-"));
	});

	afterEach(() => {
		rmSync(cwd, { recursive: true, force: true });
	});

	it("lists TODO and FIXME markers with file, line and text", async () => {
		writeTree(cwd, {
			"a.ts": "const a = 1;\n// TODO: handle errors\nconst b = 2;\n",
			"src/b.ts": "// FIXME broken on windows\n",
		});

		const result = await scanTodos(cwd);

		expect(result.limitReached).toBe(false);
		expect(result.matches).toHaveLength(2);
		expect(result.matches).toContainEqual({ file: "a.ts", line: 2, text: "// TODO: handle errors" });
		expect(result.matches).toContainEqual({ file: "src/b.ts", line: 1, text: "// FIXME broken on windows" });
	});

	it("reports every marker in a file, in line order", async () => {
		writeTree(cwd, { "a.ts": "// TODO one\nconst x = 1;\n// TODO two\n" });

		const result = await scanTodos(cwd);

		expect(result.matches.map((match) => match.line)).toEqual([1, 3]);
	});

	it("keeps colons in the marker text", async () => {
		writeTree(cwd, { "a.ts": "// TODO: see https://example.com:8080/path: now\n" });

		const result = await scanTodos(cwd);

		expect(result.matches).toEqual([
			{ file: "a.ts", line: 1, text: "// TODO: see https://example.com:8080/path: now" },
		]);
	});

	it("returns no matches when the workspace has no markers", async () => {
		writeTree(cwd, { "a.ts": "const a = 1;\n", "notes.md": "nothing to do, todo lowercase is not a marker\n" });

		const result = await scanTodos(cwd);

		expect(result).toEqual({ matches: [], limitReached: false });
	});

	it("ignores .gitignore'd paths, .git and node_modules", async () => {
		writeTree(cwd, {
			".git/HEAD": "ref: refs/heads/main\n",
			".git/info/notes": "TODO inside git metadata\n",
			".gitignore": "dist/\n",
			"dist/out.js": "// TODO generated\n",
			"node_modules/pkg/index.js": "// TODO vendored\n",
			"src/kept.ts": "// TODO keep me\n",
		});

		const result = await scanTodos(cwd);

		expect(result.matches).toEqual([{ file: "src/kept.ts", line: 1, text: "// TODO keep me" }]);
	});

	it("skips node_modules even without a .gitignore", async () => {
		writeTree(cwd, {
			"node_modules/pkg/index.js": "// FIXME vendored\n",
			"index.js": "// FIXME mine\n",
		});

		const result = await scanTodos(cwd);

		expect(result.matches.map((match) => match.file)).toEqual(["index.js"]);
	});

	it("flags when the match limit cuts the list off", async () => {
		const lines = Array.from({ length: MAX_TODO_MATCHES + 5 }, (_, index) => `// TODO item ${index}`);
		writeTree(cwd, { "many.ts": `${lines.join("\n")}\n` });

		const result = await scanTodos(cwd);

		expect(result.matches).toHaveLength(MAX_TODO_MATCHES);
		expect(result.limitReached).toBe(true);
	});
});
