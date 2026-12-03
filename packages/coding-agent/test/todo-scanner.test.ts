import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { groupTodosByFile, parseGrepOutput, scanTodos, type TodoItem } from "../src/core/todo-scanner.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

const hasRipgrep = spawnSync("rg", ["--version"]).status === 0;

describe("parseGrepOutput", () => {
	it("parses path:line: text rows into items", () => {
		const { items, notice } = parseGrepOutput(
			["src/a.ts:12: // TODO: handle errors", "src/b.ts:3:     # FIXME(dk) broken: really", "c.md:1: XXX"].join("\n"),
		);

		expect(notice).toBeUndefined();
		expect(items).toEqual([
			{ file: "src/a.ts", line: 12, marker: "TODO", text: "handle errors" },
			{ file: "src/b.ts", line: 3, marker: "FIXME", text: "broken: really" },
			{ file: "c.md", line: 1, marker: "XXX", text: "XXX" },
		]);
	});

	it("splits the path at the first :<line>: separator", () => {
		const { items } = parseGrepOutput("a.ts:7: see b.ts:9: HACK around it");

		expect(items).toEqual([{ file: "a.ts", line: 7, marker: "HACK", text: "around it" }]);
	});

	it("separates the trailing grep notice from the rows", () => {
		const { items, notice } = parseGrepOutput("a.ts:1: TODO one\n\n[500 matches limit reached. Use limit=1000 for more]");

		expect(items).toHaveLength(1);
		expect(notice).toBe("500 matches limit reached. Use limit=1000 for more");
	});

	it("returns no items for the grep tool's empty result", () => {
		expect(parseGrepOutput("No matches found")).toEqual({ items: [], notice: undefined });
		expect(parseGrepOutput("")).toEqual({ items: [], notice: undefined });
	});
});

describe("groupTodosByFile", () => {
	it("groups by file, sorted by file and line", () => {
		const items: TodoItem[] = [
			{ file: "b.ts", line: 5, marker: "TODO", text: "b5" },
			{ file: "a.ts", line: 9, marker: "HACK", text: "a9" },
			{ file: "b.ts", line: 2, marker: "FIXME", text: "b2" },
		];

		const groups = groupTodosByFile(items);

		expect(groups.map((group) => group.file)).toEqual(["a.ts", "b.ts"]);
		expect(groups[1].items.map((item) => item.line)).toEqual([2, 5]);
	});

	it("returns no groups for no items", () => {
		expect(groupTodosByFile([])).toEqual([]);
	});
});

describe.skipIf(!hasRipgrep)("scanTodos", () => {
	const cwd = mkdtempSync(join(tmpdir(), "pi-todo-scanner-"));

	beforeAll(() => {
		mkdirSync(join(cwd, "src"));
		mkdirSync(join(cwd, ".git"));
		mkdirSync(join(cwd, "ignored"));
		writeFileSync(join(cwd, ".gitignore"), "ignored/\n");
		writeFileSync(join(cwd, "src", "a.ts"), "const x = 1;\n// TODO: first\nconst y = 2; // FIXME second\n");
		writeFileSync(join(cwd, "src", "b.ts"), "// HACK temporary\n// XXX revisit\n// todo lowercase is not a marker\n");
		writeFileSync(join(cwd, "src", "c.ts"), "const TODOS = []; // TODOLIST is not a marker\n");
		writeFileSync(join(cwd, ".git", "hook.sample"), "# TODO from git internals\n");
		writeFileSync(join(cwd, "ignored", "d.ts"), "// TODO ignored by .gitignore\n");
	});
	afterAll(() => rmSync(cwd, { recursive: true, force: true }));

	it("finds markers with file and line, skipping ignored files and .git", async () => {
		const { items, notice } = await scanTodos(cwd);

		expect(notice).toBeUndefined();
		expect(groupTodosByFile(items).map((group) => [group.file, group.items.map((item) => item.line)])).toEqual([
			["src/a.ts", [2, 3]],
			["src/b.ts", [1, 2]],
		]);
		expect(items.find((item) => item.file === "src/a.ts" && item.line === 2)).toEqual({
			file: "src/a.ts",
			line: 2,
			marker: "TODO",
			text: "first",
		});
	});

	it("returns an empty result when the directory has no markers", async () => {
		const empty = mkdtempSync(join(tmpdir(), "pi-todo-scanner-empty-"));
		try {
			writeFileSync(join(empty, "a.ts"), "const clean = true;\n");

			expect(await scanTodos(empty)).toEqual({ items: [], notice: undefined });
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
	});
});

describe("/todos registration", () => {
	it("is a built-in slash command", () => {
		expect(BUILTIN_SLASH_COMMANDS.some((command) => command.name === "todos")).toBe(true);
	});
});

type TodosCommandContext = {
	sessionManager: { getCwd: () => string };
	chatContainer: { addChild: (child: unknown) => void };
	showStatus: (message: string) => void;
	showError: (message: string) => void;
	ui: { requestRender: () => void };
};

type InteractiveModePrototype = {
	handleTodosCommand(this: TodosCommandContext): Promise<void>;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

describe.skipIf(!hasRipgrep)("InteractiveMode /todos", () => {
	const cwd = mkdtempSync(join(tmpdir(), "pi-todos-command-"));
	afterAll(() => rmSync(cwd, { recursive: true, force: true }));

	function createContext(): TodosCommandContext & {
		addChild: ReturnType<typeof vi.fn>;
		showStatus: ReturnType<typeof vi.fn>;
	} {
		const addChild = vi.fn();
		return {
			sessionManager: { getCwd: () => cwd },
			chatContainer: { addChild },
			showStatus: vi.fn(),
			showError: vi.fn(),
			ui: { requestRender: vi.fn() },
			addChild,
		};
	}

	it("shows a status message when there are no markers", async () => {
		const context = createContext();
		writeFileSync(join(cwd, "clean.ts"), "export {};\n");

		await interactiveModePrototype.handleTodosCommand.call(context);

		expect(context.showStatus).toHaveBeenCalledWith("No TODO, FIXME, XXX or HACK markers found");
		expect(context.addChild).not.toHaveBeenCalled();
	});

	it("adds the grouped list to the chat when markers exist", async () => {
		const context = createContext();
		writeFileSync(join(cwd, "todo.ts"), "// TODO: write it\n");

		await interactiveModePrototype.handleTodosCommand.call(context);

		expect(context.showStatus).not.toHaveBeenCalled();
		expect(context.addChild).toHaveBeenCalledTimes(2);
		expect(context.ui.requestRender).toHaveBeenCalled();
	});
});
