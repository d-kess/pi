import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanTodos, TODO_SCAN_LIMIT } from "../src/core/todo-scanner.ts";
import { getToolPath } from "../src/utils/tools-manager.ts";

// The scanner runs ripgrep; without it (offline sandboxes) there is nothing to exercise.
const hasRipgrep = getToolPath("rg") !== null;

describe.skipIf(!hasRipgrep)("scanTodos", () => {
	let cwd: string;

	function write(relativePath: string, content: string): void {
		const absolutePath = join(cwd, relativePath);
		mkdirSync(dirname(absolutePath), { recursive: true });
		writeFileSync(absolutePath, content);
	}

	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "pi-todo-scanner-"));
	});

	afterEach(() => {
		rmSync(cwd, { recursive: true, force: true });
	});

	it("groups TODO and FIXME comments by file with line numbers", async () => {
		write("src/b.ts", "const x = 1;\n// TODO: handle errors\nconst y = 2; /* FIXME broken */\n");
		write("a.py", "# TODO write docs\nprint('hi')\n");

		const result = await scanTodos(cwd);

		expect(result).toEqual({
			kind: "found",
			total: 3,
			limited: false,
			files: [
				{ path: "a.py", items: [{ kind: "TODO", line: 1, text: "TODO write docs" }] },
				{
					path: "src/b.ts",
					items: [
						{ kind: "TODO", line: 2, text: "TODO: handle errors" },
						{ kind: "FIXME", line: 3, text: "FIXME broken */" },
					],
				},
			],
		});
	});

	it("ignores markers that are not in comments or are part of a longer word", async () => {
		write("code.ts", 'const TODO = 1;\nconst s = "FIXME";\n// TODOS are not markers\n// MYTODO neither\n');

		expect(await scanTodos(cwd)).toEqual({ kind: "none" });
	});

	it("skips paths matched by .gitignore, also outside a git repository", async () => {
		write(".gitignore", "build/\n*.log\n");
		write("build/out.js", "// TODO generated\n");
		write("debug.log", "# TODO log noise\n");
		write("kept.js", "// FIXME kept\n");

		const result = await scanTodos(cwd);

		expect(result).toEqual({
			kind: "found",
			total: 1,
			limited: false,
			files: [{ path: "kept.js", items: [{ kind: "FIXME", line: 1, text: "FIXME kept" }] }],
		});
	});

	it("skips the .git directory but finds other dotfiles", async () => {
		write(".git/info/note", "# TODO inside git\n");
		write(".github/ci.yml", "# TODO pin versions\n");

		const result = await scanTodos(cwd);

		expect(result).toMatchObject({ kind: "found", total: 1, files: [{ path: ".github/ci.yml" }] });
	});

	it("skips node_modules and dist without a .gitignore", async () => {
		write("node_modules/pkg/index.js", "// TODO dependency\n");
		write("packages/a/dist/out.js", "// TODO build output\n");
		write("src/main.ts", "// TODO real\n");

		const result = await scanTodos(cwd);

		expect(result).toMatchObject({ kind: "found", total: 1, files: [{ path: "src/main.ts" }] });
	});

	it("returns none for an empty directory", async () => {
		expect(await scanTodos(cwd)).toEqual({ kind: "none" });
	});

	it("stops at the limit and reports that results were cut off", async () => {
		const lines = Array.from({ length: TODO_SCAN_LIMIT + 5 }, (_, i) => `// TODO item ${i}`);
		write("many.ts", `${lines.join("\n")}\n`);

		const result = await scanTodos(cwd);

		expect(result).toMatchObject({ kind: "found", total: TODO_SCAN_LIMIT, limited: true });
	});

	it("rejects when the signal is already aborted", async () => {
		const controller = new AbortController();
		controller.abort();

		await expect(scanTodos(cwd, controller.signal)).rejects.toThrow("Operation aborted");
	});
});
