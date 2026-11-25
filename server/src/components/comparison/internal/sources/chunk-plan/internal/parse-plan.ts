import { posix } from "node:path";
import { InvalidComparisonSelectionError } from "../../../source-errors.ts";

type Action = "CREATE" | "UPDATE" | "DELETE";
export interface PlanEntry {
	readonly action: Action;
	readonly path: string;
	readonly notes: string;
}
type UnsafeEntry = { readonly action: Action; readonly entry: number };

function malformed(): never {
	throw new InvalidComparisonSelectionError("Unsupported or ambiguous ChunkPlan Files section");
}

export function ordinaryPath(path: string): boolean {
	return (
		!!path &&
		!path.includes("\0") &&
		!path.includes("\\") &&
		!/^[a-z]:/i.test(path) &&
		path.split("/").every((part) => !!part && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
	);
}

export function parsePlan(text: string, planPath: string): readonly (PlanEntry | UnsafeEntry)[] {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const sections = lines.flatMap((line, index) => (/^## Files\s*$/.test(line) ? [index] : []));
	if (sections.length !== 1) malformed();
	const start = sections[0];
	if (start === undefined) malformed();
	const entries: (PlanEntry | UnsafeEntry)[] = [];
	let pending: { action: Action; path: string; notes: string[] } | undefined;
	function finish() {
		if (!pending) return;
		while (pending.notes.at(-1)?.trim() === "") pending.notes.pop();
		if (!pending.notes.some((line) => line.trim())) malformed();
		const { action, path, notes } = pending;
		entries.push(
			Object.freeze(
				ordinaryPath(path) ? { action, path, notes: `${notes.join("\n")}\n` } : { action, entry: entries.length + 1 },
			),
		);
		if (entries.length > 1024) malformed();
		pending = undefined;
	}
	for (const line of lines.slice(start + 1)) {
		if (/^#{1,2}(?:\s|$)/.test(line)) {
			finish();
			break;
		}
		if (/^(?:[-*+]\s*|\d+[.)]\s+)(?:CREATE|UPDATE|DELETE|MOVE|RENAME)\b/.test(line) && !/^- /.test(line)) malformed();
		if (/^- /.test(line)) {
			finish();
			const row = /^- (CREATE|UPDATE|DELETE) (?:`([^`]+)`|\[([^\]]+)\]\((<[^>]+>|[^)]+)\))\s*$/.exec(line);
			if (!row) malformed();
			let path = row[2];
			if (path === undefined) {
				let destination = row[4];
				if (!destination) malformed();
				if (destination.startsWith("<")) destination = destination.slice(1, -1);
				if (/^[a-z][a-z\d+.-]*:/i.test(destination) || destination.startsWith("/") || /[?#]/.test(destination))
					malformed();
				try {
					destination = decodeURIComponent(destination);
				} catch {
					malformed();
				}
				if (destination.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(destination)) malformed();
				path = posix.normalize(posix.join(posix.dirname(planPath), destination));
			}
			pending = { action: row[1] as Action, path, notes: [] };
		} else if (/^(?: {2,}|\t)/.test(line) && pending) pending.notes.push(line);
		else if (!line.trim() && pending) pending.notes.push(line);
		else if (pending) finish();
	}
	finish();
	const paths = entries.flatMap((entry) => ("path" in entry ? [entry.path] : []));
	for (const [index, left] of paths.entries()) {
		for (const right of paths.slice(index + 1)) {
			if (left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)) malformed();
		}
	}
	return Object.freeze(entries);
}
