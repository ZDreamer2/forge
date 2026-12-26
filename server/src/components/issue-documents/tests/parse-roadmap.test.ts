import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRoadmap } from "../internal/parse-roadmap.ts";

function valid(source: string) {
	const result = parseRoadmap(source);
	assert.equal(result.status, "valid", JSON.stringify(result.status === "invalid" && result.diagnostics));
	return result;
}
function invalid(source: string) {
	const result = parseRoadmap(source);
	assert.equal(result.status, "invalid", source.slice(0, 200));
	assert.deepEqual(Object.keys(result).sort(), ["diagnostics", "status"]);
	assert.ok(result.diagnostics.length);
	return result.diagnostics;
}

test("wrapped paragraphs, mixed line endings, tabs and interleaved nested groups retain source positions", () => {
	const result = valid(
		"\uFEFF# Roadmap\rIntro | [scope](a(b).md)\r\ncontinues\n\nNext.\n" +
			"- Group: **Delivery** (no Herdr)\n\t- First\n\t- Group: Child\n\t\t- Chunk 9 (DONE): Build\n\t\t  it\n\n\t- Between\n\t- Chunk 2: Ship (I02)\n\t- Last\n- Chunk 9007199254740991: Outside",
	);
	assert.deepEqual(result.intro, ["Intro | scope continues", "Next."]);
	assert.deepEqual(result.items, [
		{
			kind: "group",
			title: "**Delivery** (no Herdr)",
			line: 6,
			children: [
				{ kind: "detail", text: "First", line: 7, children: [] },
				{
					kind: "group",
					title: "Child",
					line: 8,
					children: [{ kind: "chunk", title: "Build it", line: 9, number: 9, status: "done", details: [] }],
				},
				{ kind: "detail", text: "Between", line: 12, children: [] },
				{ kind: "chunk", title: "Ship (I02)", line: 13, number: 2, status: "planned", details: [] },
				{ kind: "detail", text: "Last", line: 14, children: [] },
			],
		},
		{ kind: "chunk", title: "Outside", line: 15, number: Number.MAX_SAFE_INTEGER, status: "planned", details: [] },
	]);
});

test("trim only separated trailing navigation, not descriptive labels or qualifications", () => {
	const rows = [
		["Ship (DONE) — [plan](01-A/ChunkPlan.md) · [Verification](DesignPrototype.md#notes)", "Ship"],
		["Ship. [Delivery record](CommitMessage.md)", "Ship."],
		[
			"Ship. [Delivery record](CommitMessage.md) (no separate ChunkPlan).",
			"Ship. Delivery record (no separate ChunkPlan).",
		],
		["Compare modes — [regional and combined results](results.md)", "Compare modes — regional and combined results"],
		["Check and [verified legacy hit sets](Verification.md)", "Check and verified legacy hit sets"],
		["Acceptance — pending/deferred", "Acceptance — pending/deferred"],
		["Client (pure client module) | [plan](other.md)", "Client (pure client module)"],
		["Follow-up (#28684) – `08-Test/ChunkPlan.md`", "Follow-up (#28684)"],
		["Build - 09-Setup/", "Build"],
	] as const;
	const { items } = valid(rows.map(([source], i) => `- Chunk ${i + 1}: ${source}`).join("\n"));
	assert.deepEqual(
		items.map((item) => item.title),
		rows.map(([, title]) => title),
	);
	assert.deepEqual(
		items.map((item) => item.kind === "chunk" && item.status),
		rows.map((_, i) => (i ? "planned" : "done")),
	);
});

test("prune references bottom-up but preserve nested explanations, inline code and prose around artifacts", () => {
	const { items } = valid(`- Chunk 1: Setup
  - 01-A/
  - [14-Folder/](other.md)
    - Plan: [prerequisite](other.md)
  - Verification: [results](results.md)
  - Artifacts: [one](x), [two](y)
  - \`01-A/ChunkPlan.md\`
- Chunk 2: Notes
  - [plan](ChunkPlan.md)
    - [Preserve supplier ordering](02-Notes/rules.md#ordering)
  - [Local checks](Verification.md#local) passed; see [matrix](docs/a(b).md)
    and [proof](<docs/a ) b.md>) ![chart](chart.png).
  - Chunk 2 observation refines ownership facts:
    - Keep \`[literal](link)\` and [\`label\`](CommitMessage.md)`);
	assert.deepEqual(
		items.map((item) => item.kind === "chunk" && item.details),
		[
			[],
			[
				{
					kind: "detail",
					text: "plan",
					line: 9,
					children: [{ kind: "detail", text: "Preserve supplier ordering", line: 10, children: [] }],
				},
				{ kind: "detail", text: "Local checks passed; see matrix and proof chart.", line: 11, children: [] },
				{
					kind: "detail",
					text: "Chunk 2 observation refines ownership facts:",
					line: 13,
					children: [{ kind: "detail", text: "Keep `[literal](link)` and `label`", line: 14, children: [] }],
				},
			],
		],
	);
});

test("distinguish status slots in populated groups from ordinary context", () => {
	const group = "- Group: Release\n  - Chunk 1: Prepare\n";
	for (const slot of ["(DONE: local only)", "(WIP: waiting)", "done", "IN PROGRESS", "(SKIPPED)"]) {
		assert.equal(invalid(`${group}  - Chunk 2 ${slot}: Deploy`)[0]?.line, 3);
	}
	const { items } = valid(`${group}  - Group permissions: preserve roles\n  - Chunk dependencies: check ordering`);
	const root = items[0];
	assert.ok(root?.kind === "group");
	assert.deepEqual(
		root.children.map((child) => child.kind),
		["chunk", "detail", "detail"],
	);
});

test("completion requires a literal marker and a descriptive title after removing it", () => {
	for (const title of ["[plan](ChunkPlan.md)", "01-Setup/"]) {
		assert.match(invalid(`- Chunk 1: Prepare\n- Chunk 2: ${title} (DONE)`)[0]?.message ?? "", /title/);
	}
	const { items } = valid(`- Chunk 1: Compare [(DONE)](rules.md)
  - ![](chart.png)
  - See [![diagram](preview.png)](design.md)
  - ![](empty.png)
    - Explanation
- Chunk 2: Show ![(DONE)](image.png)`);
	assert.deepEqual(
		items.map((item) => item.kind === "chunk" && [item.title, item.status]),
		[
			["Compare (DONE)", "planned"],
			["Show (DONE)", "planned"],
		],
	);
	const first = items[0];
	assert.ok(first?.kind === "chunk");
	assert.deepEqual(
		first.details.map((detail) => [detail.text, detail.children.map((child) => child.text)]),
		[
			["See diagram", []],
			["", ["Explanation"]],
		],
	);
});

const baseline = "- Chunk 1: Good\n";
test("invalid numbers, titles, statuses and hierarchy cannot hide behind an otherwise valid chunk", () => {
	for (const item of [
		"Chunk 0: Bad",
		"Chunk 01: Bad",
		"Chunk 9007199254740992: Bad",
		"Chunk -2: Bad",
		"Chunk 2:",
		"Chunk 2: (DONE)",
		"Chunk 2: — [plan](ChunkPlan.md)",
		"Chunk 2: [plan](ChunkPlan.md)",
		"Chunk 2 (DONE): A (DONE)",
		"Chunk 2: A (DONE) (DONE)",
		"Chunk 2 DONE: A",
		"Chunk 2 (DONE — local only): A",
		"Chunk 2 (WIP): A",
		"Chunk 2 (SKIPPED): A",
		"Group:",
		"Group 1: Team",
		"Group: Team (DONE)",
		"Group: Team (deferred)",
		"detail",
	]) {
		const suffix = item.startsWith("Group") ? "\n  - Chunk 3: Inside" : "";
		assert.equal(invalid(`${baseline}- ${item}${suffix}`)[0]?.line, 2, item);
	}
	for (const status of [
		"done",
		"DONE locally",
		"WIP",
		"in progress",
		"SKIPPED",
		"DROPPED",
		"CANCELLED",
		"POSTPONED",
		"DEFERRED",
		"Partial",
		"PENDING",
		"blocked",
		"SUPERSEDED",
		"ROLLED BACK",
	]) {
		invalid(`${baseline}- Chunk 2: Work (${status}) — [plan](plan.md)`);
	}
	for (const header of ["Chunk 2", "Chunk 1.2", "Chunk 10A", "Chunk", "Group 1", "Group"]) {
		invalid(`${baseline}  - ${header}: Nested`);
		invalid(`${baseline}  - Detail\n    - ${header}: Nested`);
	}
});

test("late group errors precede duplicate and layout errors; empty subgroups need their own chunk", () => {
	const errors = invalid(`${baseline}- Group: Empty\n  - Group: Also empty\n    - 02-Plan/\n- Chunk 1: Again\n## End`);
	assert.deepEqual(
		errors.map((d) => d.line),
		[2, 3, 5, 6],
	);
	assert.match(errors[2]?.message ?? "", /line 1/);
	assert.deepEqual(
		invalid("- Group: Parent\n  - Group: Empty\n  - Chunk 1: Good").map((d) => d.line),
		[2],
	);
	for (const source of ["", "# Roadmap", "intro"]) assert.equal(invalid(source)[0]?.line, 1);
});

test("unsupported blocks, trailing prose and broken indentation report their own lines", () => {
	for (const row of [
		"# Again",
		"## Heading",
		"| table |",
		"--- | ---",
		"> quote",
		"---",
		"***",
		"1. item",
		"* item",
		"+ item",
		"  - [x] task",
		"  - [ ] task",
		"text",
		" - detail",
		"\n  paragraph",
		"  - note\n    - nested\n   - misaligned",
	]) {
		const source = `# Roadmap\n${baseline}${row}`;
		assert.equal(invalid(source)[0]?.line, source.split("\n").length, row);
	}
	assert.equal(invalid(`    code\n\n${baseline}`)[0]?.line, 1);
	assert.equal(invalid(`${baseline}\n      - code`)[0]?.line, 3);
	assert.equal(valid(`${baseline}      continuation`).items[0]?.title, "Good continuation");
	for (const marker of ["---", "```", "~~~"]) {
		const start = `${marker}\n${"## ignored\n".repeat(60)}`;
		assert.deepEqual(
			invalid(`${start}${marker}\n${baseline}## last`).map((d) => d.line),
			[1, 64],
		);
		assert.deepEqual(
			invalid(start).map((d) => d.line),
			[1],
		);
	}
});

test("bound nesting, diagnostics and unmatched delimiter scans on admitted documents", () => {
	const deep = Array.from({ length: 32 }, (_, i) => `${"  ".repeat(i + 1)}- detail`).join("\n");
	assert.equal(invalid(baseline + deep)[0]?.line, 33);
	assert.deepEqual(
		invalid(baseline + "## Bad\n".repeat(100)).map((d) => d.line),
		Array.from({ length: 50 }, (_, i) => i + 2),
	);
	const title = "[x](".repeat(250000);
	assert.equal(valid(`- Chunk 1: ${title}`).items[0]?.title, title);
});
