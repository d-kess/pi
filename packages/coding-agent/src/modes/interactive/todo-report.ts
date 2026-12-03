// Formats a TODO scan result as themed text grouped by file, for the /todos command.

import { groupTodosByFile, type TodoScanResult, type TodoTag } from "../../core/todo-scanner.ts";
import { type ThemeColor, theme } from "./theme/theme.ts";

const TAG_COLORS: Record<TodoTag, ThemeColor> = {
	TODO: "accent",
	FIXME: "error",
	HACK: "warning",
	XXX: "error",
};

/** Builds the /todos output. Call it on every render so it follows theme changes. */
export function formatTodoReport(result: TodoScanResult): string {
	const { items, limitReached } = result;
	if (items.length === 0) {
		return theme.fg("dim", "No TODO, FIXME, HACK or XXX markers found.");
	}

	const groups = groupTodosByFile(items);
	const lineWidth = Math.max(...items.map((item) => String(item.line).length));
	const tagWidth = Math.max(...items.map((item) => item.tag.length));
	const count = `${items.length}${limitReached ? "+" : ""}`;
	const lines = [
		`${theme.bold("Todos")} ${theme.fg("dim", `(${count} ${items.length === 1 ? "marker" : "markers"} in ${groups.length} ${groups.length === 1 ? "file" : "files"})`)}`,
	];
	for (const group of groups) {
		lines.push("", theme.fg("accent", group.file));
		for (const item of group.items) {
			const line = theme.fg("dim", String(item.line).padStart(lineWidth));
			const tag = theme.fg(TAG_COLORS[item.tag], item.tag.padEnd(tagWidth));
			lines.push(`  ${line}  ${tag}  ${item.text}`.trimEnd());
		}
	}
	if (limitReached) {
		lines.push("", theme.fg("dim", `Showing the first ${items.length} markers; more exist.`));
	}
	return lines.join("\n");
}
