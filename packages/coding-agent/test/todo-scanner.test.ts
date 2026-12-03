import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { groupTodosByFile, scanTodos, type TodoItem } from "../src/core/todo-scanner.ts";

describe("scanTodos", () => {
	let dir: string;

	function write(relativePath: string, content: string): void {
		const filePath = join(dir, relativePath);
		mkdirSync(dirname(filePath), { recursive: true });
		writeFileSync(filePath, content);
	}

	beforeEach(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-todo-scanner-")));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	describe("marker detection", () => {
		it("finds TODO, FIXME, HACK and XXX with file, line, tag and text", async () => {
			write(
				"src/a.ts",
				[
					"const a = 1;",
					"// TODO: handle empty input",
					"// FIXME race on reload",
					"// HACK: skip the cache",
					"// XXX revisit",
				].join("\n"),
			);

			const result = await scanTodos(dir);

			expect(result.limitReached).toBe(false);
			expect(result.items).toEqual<TodoItem[]>([
				{ file: "src/a.ts", line: 2, tag: "TODO", text: "handle empty input" },
				{ file: "src/a.ts", line: 3, tag: "FIXME", text: "race on reload" },
				{ file: "src/a.ts", line: 4, tag: "HACK", text: "skip the cache" },
				{ file: "src/a.ts", line: 5, tag: "XXX", text: "revisit" },
			]);
		});

		it("drops an owner and comment closers from the text", async () => {
			write("a.ts", "/* TODO(alice): tighten this */\n<!-- FIXME: markup -->\n");

			const result = await scanTodos(dir);

			expect(result.items.map((item) => item.text)).toEqual(["tighten this", "markup"]);
		});

		it("returns an empty text for a bare marker", async () => {
			write("a.ts", "// TODO\n");

			const result = await scanTodos(dir);

			expect(result.items).toEqual<TodoItem[]>([{ file: "a.ts", line: 1, tag: "TODO", text: "" }]);
		});

		it("matches whole upper-case words only", async () => {
			write("a.ts", "const TODOS = [];\n// todo lower case\nconst MYXXX = 1;\n");

			const result = await scanTodos(dir);

			expect(result.items).toEqual([]);
		});

		it("lists files in path order", async () => {
			write("b.ts", "// TODO second\n");
			write("a/z.ts", "// TODO first\n");

			const result = await scanTodos(dir);

			expect(result.items.map((item) => item.file)).toEqual(["a/z.ts", "b.ts"]);
		});

		it("stops at the limit and reports it", async () => {
			write("a.ts", "// TODO 1\n// TODO 2\n// TODO 3\n");

			const result = await scanTodos(dir, 2);

			expect(result.limitReached).toBe(true);
			expect(result.items.map((item) => item.text)).toEqual(["1", "2"]);
		});

		it("does not report the limit when the matches fit exactly", async () => {
			write("a.ts", "// TODO 1\n// TODO 2\n");

			const result = await scanTodos(dir, 2);

			expect(result.limitReached).toBe(false);
			expect(result.items).toHaveLength(2);
		});
	});

	describe("ignored paths", () => {
		it("skips paths that .gitignore excludes", async () => {
			write(".gitignore", "build/\n*.log\n");
			write("build/out.js", "// TODO generated\n");
			write("debug.log", "TODO log line\n");
			write("src/kept.ts", "// TODO kept\n");

			const result = await scanTodos(dir);

			expect(result.items.map((item) => item.file)).toEqual(["src/kept.ts"]);
		});

		it("skips the .git directory but keeps other hidden files", async () => {
			write(".git/COMMIT_EDITMSG", "TODO in git metadata\n");
			write(".github/workflows/ci.yml", "# TODO pin the runner\n");

			const result = await scanTodos(dir);

			expect(result.items.map((item) => item.file)).toEqual([".github/workflows/ci.yml"]);
		});
	});

	describe("empty result", () => {
		it("returns no items for a directory without markers", async () => {
			write("a.ts", "export const a = 1;\n");

			const result = await scanTodos(dir);

			expect(result).toEqual({ items: [], limitReached: false });
		});

		it("returns no items for an empty directory", async () => {
			const result = await scanTodos(dir);

			expect(result).toEqual({ items: [], limitReached: false });
		});
	});
});

describe("groupTodosByFile", () => {
	it("groups items by file in order of first appearance", () => {
		const items: TodoItem[] = [
			{ file: "a.ts", line: 1, tag: "TODO", text: "one" },
			{ file: "b.ts", line: 4, tag: "FIXME", text: "two" },
			{ file: "a.ts", line: 9, tag: "HACK", text: "three" },
		];

		expect(groupTodosByFile(items)).toEqual([
			{ file: "a.ts", items: [items[0], items[2]] },
			{ file: "b.ts", items: [items[1]] },
		]);
	});

	it("returns no groups for no items", () => {
		expect(groupTodosByFile([])).toEqual([]);
	});
});
