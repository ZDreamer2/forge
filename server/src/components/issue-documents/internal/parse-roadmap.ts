import { inline, inlineTitle } from "./roadmap-inline.ts";

type Detail = { kind: "detail"; line: number; text: string; children: Detail[] };
type Chunk = {
	kind: "chunk";
	line: number;
	number: number;
	status: "planned" | "done";
	title: string;
	details: Detail[];
};
type Group = { kind: "group"; line: number; title: string; children: (Group | Chunk | Detail)[] };
type Diagnostic = { line: number; message: string };
export type RoadmapStructure =
	| { status: "valid"; intro: string[]; items: (Chunk | Group)[] }
	| { status: "invalid"; diagnostics: Diagnostic[] };

type Bullet = { line: number; indent: number; column: number; lines: string[]; children: Bullet[] };
type Report = (line: number, message: string) => void;

function columns(space: string, start = 0) {
	for (const char of space) start += char === "\t" ? 4 - (start % 4) : 1;
	return start;
}

function unsupported(text: string) {
	return (
		/^(?:#{1,6}(?:\s|$)|>|\||`{3}|~{3}|(?:[+*]|\d+[.)])(?:\s|$)|\[[ xX]\](?:\s|$))/.test(text) ||
		/^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|=+)$/.test(text) ||
		/^:?-+:?\s*\|/.test(text)
	);
}

function layout(content: string, report: Report) {
	const intro: string[][] = [];
	const roots: Bullet[] = [];
	const stack: Bullet[] = [];
	let block: string | undefined;
	let leading = true,
		wrapped = false;
	for (const [index, raw] of content
		.replace(/^\uFEFF/, "")
		.split(/\r\n?|\n/)
		.entries()) {
		const line = index + 1;
		const text = raw.trim();
		if (block) {
			if (block === "---" ? text === "---" || text === "..." : text.startsWith(block) && /^(`+|~+)$/.test(text))
				block = undefined;
			continue;
		}
		if (!text) {
			wrapped = false;
			continue;
		}
		const first = leading;
		leading = false;
		const indent = columns(raw.slice(0, raw.length - raw.trimStart().length));
		if (!stack.length && !wrapped && indent >= 4) {
			report(line, "Remove code block indentation before the roadmap.");
			continue;
		}
		if (first && /^#\s+\S/.test(text)) continue;
		const marker = /^-(\s+|$)/.exec(text);
		const body = text.slice(marker?.[0].length ?? 0);
		block = first && text === "---" ? "---" : /^(`{3,}|~{3,})/.exec(body)?.[0];
		if (block || unsupported(text) || unsupported(body) || !body) {
			report(line, "Expected a paragraph or a non-empty '-' item, not an unsupported Markdown block.");
			wrapped = false;
			continue;
		}
		if (!marker) {
			const current = stack.at(-1);
			if (!current) {
				if (!wrapped) intro.push([]);
				intro.at(-1)?.push(text);
			} else if (wrapped && indent >= current.column) current.lines.push(text);
			else report(line, "Indent wrapped text under its item without a blank line, or start a new '-' item.");
			wrapped = true;
			continue;
		}
		while (stack.length && indent < (stack.at(-1)?.indent ?? 0)) stack.pop();
		if (stack.at(-1)?.indent === indent) stack.pop();
		const parent = stack.at(-1);
		const siblings = parent?.children ?? roots;
		if (!wrapped && parent && indent >= parent.column + 4)
			report(line, "Remove code block indentation before the child bullet.");
		else if (indent < (parent?.column ?? 0) || (siblings[0] ? siblings[0].indent !== indent : !parent && indent > 3))
			report(line, "Align the bullet with its siblings or indent to its parent's content column.");
		// Bound every subsequent recursive pass, including projection and JSON serialization.
		if (stack.length >= 32) {
			report(line, "Limit roadmap nesting to 32 levels.");
			continue;
		}
		const bullet = { line, indent, column: columns(marker[1] ?? "", indent + 1), lines: [body], children: [] };
		siblings.push(bullet);
		stack.push(bullet);
		wrapped = true;
	}
	return { intro: intro.map((lines) => inline(lines.join(" ")).text), roots };
}

function titleOf(source: string, chunk: boolean, done: boolean, line: number, report: Report) {
	const { title, referenceOnly, marker, repeated } = inlineTitle(source, chunk);
	if (marker && (!chunk || done || repeated || marker !== "(DONE)"))
		report(line, "Only chunks may carry a single exact (DONE) marker.");
	if (!title || referenceOnly || !/[^\s—–·|.-]/.test(title))
		report(line, "Provide a title beyond the status and references.");
	return { title, done: done || marker === "(DONE)" };
}

// A colon inside a status is already a malformed header, not a way
// to turn a chunk into prose. Keep “Group context:” and longer notes.
function headerKind(prefix: string) {
	const match = /^(Chunk|Group)(?=\s|$)/.exec(prefix);
	if (!match) return;
	const rest = prefix.slice(match[0].length).trim();
	if (!rest || rest.startsWith("(")) return match[0];
	const number = /^[+-]?\d\S*/.exec(rest);
	if (!number) return;
	const slot = rest.slice(number[0].length).trim();
	if (!slot || slot.startsWith("(") || /^(?:\S+|in progress|rolled back)$/i.test(slot)) return match[0];
	return;
}

export function parseRoadmap(content: string): RoadmapStructure {
	const diagnostics: Diagnostic[] = [];
	function report(line: number, message: string) {
		// Layout and subtree checks discover errors out of order. Keep only the earliest 50.
		if (diagnostics.length === 50 && line >= (diagnostics.at(-1)?.line ?? 0)) return;
		let at = diagnostics.length;
		while (at && (diagnostics[at - 1]?.line ?? 0) > line) at--;
		diagnostics.splice(at, 0, { line, message });
		if (diagnostics.length > 50) diagnostics.pop();
	}
	const { roots, intro } = layout(content, report);
	const numbers = new Map<number, number>();
	function visit(bullet: Bullet, parent: "root" | "group" | "chunk" | "detail"): Group | Chunk | Detail | undefined {
		const { line, children } = bullet;
		const source = bullet.lines.join(" ");
		const colon = source.indexOf(":");
		const prefix = colon < 0 ? "" : source.slice(0, colon);
		const header = headerKind(prefix);
		if (!header) {
			if (parent === "root") report(line, "Start a root item with 'Group:' or 'Chunk N:'.");
			const { text, referenceOnly } = inline(source);
			const nested = details(children, "detail");
			if (!nested.length && (referenceOnly || !text)) return;
			return { kind: "detail", line, text, children: nested };
		}
		if (parent === "chunk" || parent === "detail") report(line, "Only groups can contain chunks or groups.");
		const name = source.slice(colon + 1).trim();
		if (header === "Group") {
			if (prefix !== "Group") report(line, "Use 'Group:' without a number or status.");
			const { title } = titleOf(name, false, false, line, report);
			const nodes: Group["children"] = [];
			for (const child of children) {
				const node = visit(child, "group");
				if (node) nodes.push(node);
			}
			if (!nodes.some((node) => node.kind !== "detail")) {
				report(line, "Include at least one chunk in this group.");
				return;
			}
			return { kind: "group", title, line, children: nodes };
		}
		const match = /^Chunk\s+([1-9]\d*)(?:\s+(\(DONE\)))?$/.exec(prefix);
		const number = Number(match?.[1]);
		if (!Number.isSafeInteger(number))
			report(line, "Use 'Chunk N:' or 'Chunk N (DONE):' with a positive safe integer and no leading zeros.");
		else {
			const previous = numbers.get(number);
			if (previous) report(line, `Chunk ${number} already appears on line ${previous}.`);
			else numbers.set(number, line);
		}
		const { title, done } = titleOf(name, true, !!match?.[2], line, report);
		return {
			kind: "chunk",
			number,
			title,
			line,
			status: done ? "done" : "planned",
			details: details(children, "chunk"),
		};
	}
	function details(children: Bullet[], parent: "chunk" | "detail") {
		const result: Detail[] = [];
		for (const child of children) {
			const node = visit(child, parent);
			if (node?.kind === "detail") result.push(node);
		}
		return result;
	}
	const items: (Chunk | Group)[] = [];
	for (const root of roots) {
		const item = visit(root, "root");
		if (item && item.kind !== "detail") items.push(item);
	}
	if (!numbers.size && !diagnostics.length) report(1, "Add at least one '- Chunk N: title' item.");
	return diagnostics.length ? { status: "invalid", diagnostics } : { status: "valid", intro, items };
}
