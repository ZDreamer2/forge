import assert from "node:assert/strict";
import { test } from "node:test";
import { type AnalysisNode, createAnalysisTree, createWorkspaceTree, finalizeAnalysis } from "../index.ts";

function fixture() {
	const base = createWorkspaceTree({ root: "/workspace", codebases: [], repositories: [{ path: "." }] });
	base.insert({
		repo: ".",
		path: "tests/critical/a",
		current: { kind: "file" },
		statistics: { added: 4, removed: 2, binary: false },
	});
	base.insert({
		repo: ".",
		path: "tests/b",
		current: { kind: "file" },
		statistics: { added: 7, removed: 3, binary: false },
	});
	base.insert({
		repo: ".",
		path: "destination/moved",
		from: "former/moved",
		kind: "renamed",
		renameContentChanged: true,
		base: { kind: "file" },
		current: { kind: "file" },
		statistics: { added: 2, removed: 1, binary: false },
	});
	base.insert({
		repo: ".",
		path: "mixed",
		base: { kind: "file" },
		current: { kind: "directory" },
		statistics: { added: 1, removed: 4, binary: false },
	});
	base.insert({
		repo: ".",
		path: "mixed/child",
		current: { kind: "file" },
		statistics: { added: 5, removed: 0, binary: false },
	});
	return base;
}
test("signals retain valid metadata independently of other annotations", () => {
	const handler = { id: "workspace#annotateNode" };
	const node = createAnalysisTree(fixture(), { currentHandler: () => handler, checkActive: () => {} }).root;
	const location = { side: "current", line: 1, column: 2 } as const;
	const messageEmphasis = { start: 0, end: 4 };
	const metadata = { check: "  file-size\t", acceptance: " Add a reason. ", message: "override" };
	node.warn("size limit", location, messageEmphasis, metadata);
	metadata.check = "changed";
	node.notice("guidance", undefined, undefined, { check: "two words", acceptance: "Use a marker." });
	node.warn("token", undefined, undefined, { check: "size", acceptance: "  " });
	assert.deepEqual(
		[...node.signals],
		[
			{
				severity: "warning",
				message: "size limit",
				handler,
				location,
				messageEmphasis,
				check: "file-size",
				acceptance: "Add a reason.",
			},
			{ severity: "notice", message: "guidance", handler, acceptance: "Use a marker." },
			{ severity: "warning", message: "token", handler, check: "size" },
		],
	);
	for (const invalid of [null, 42, { check: "  " }, { check: 1, acceptance: false }]) {
		// @ts-expect-error Untyped extensions can supply malformed metadata.
		node.notice("plain", undefined, undefined, invalid);
		const plain = node.signals.at(-1);
		assert.ok(plain && plain.message === "plain");
		assert.equal(Object.hasOwn(plain, "check"), false);
		assert.equal(Object.hasOwn(plain, "acceptance"), false);
	}
});
test("run facade navigation, independent annotations, final inheritance and own-plus-child totals", () => {
	const base = fixture();
	let identity = { id: "workspace#annotateNode" };
	const deps = { currentHandler: () => identity, checkActive: () => {} };
	const a = createAnalysisTree(base, deps);
	const b = createAnalysisTree(base, deps);
	const tests = a.nodes.get("tests");
	const critical = a.nodes.get("tests/critical");
	assert.ok(tests && critical);
	tests.deemphasize("tests");
	tests.warn("Visible through deemphasis");
	critical.restoreNormalEmphasis();
	const hidden = a.nodes.get("tests/b");
	assert.ok(hidden);
	hidden.hide("noise");
	hidden.warn("Still visible");
	identity = { id: "codebase:shared#annotateNode" };
	critical.emphasize("important");
	assert.equal(critical.emphasis?.handler.id, "codebase:shared#annotateNode");
	assert.deepEqual(critical.emphasis?.handler, { id: "codebase:shared#annotateNode" });
	assert.equal(critical.parent, tests);
	assert.equal(tests.children[0], hidden);
	assert.equal(a.root.parent, undefined);
	assert.deepEqual(
		[...critical.walk()].map((n) => n.path),
		["tests/critical", "tests/critical/a"],
	);
	const final = finalizeAnalysis(a);
	assert.deepEqual(final.nodes.get(".")?.rawTotals, { added: 19, removed: 10 });
	assert.deepEqual(final.nodes.get(".")?.attentionTotals, { added: 12, removed: 7 });
	assert.deepEqual(final.nodes.get(".")?.signalCounts, { notice: 0, warning: 2 });
	assert.deepEqual(final.nodes.get("former")?.rawTotals, { added: 0, removed: 0 });
	assert.deepEqual(final.nodes.get("mixed")?.rawTotals, { added: 6, removed: 4 });
	assert.equal(final.nodes.get("tests/critical/a")?.effectiveEmphasis.origin, "tests/critical");
	assert.equal(final.nodes.get("tests/critical/a")?.effectiveEmphasis.handler?.id, "codebase:shared#annotateNode");
	assert.equal(b.nodes.get("tests")?.emphasis, undefined);
	assert.equal("emphasis" in (base.nodes.get("tests") ?? {}), false);
	assert.equal(base.nodes.get("destination/moved")?.renameContentChanged, true);
	function rejected(node: AnalysisNode) {
		// @ts-expect-error Source statistics are readonly in analysis.
		node.statistics = { added: 1, removed: 0, binary: false };
		// @ts-expect-error Direct signal arrays cannot be appended.
		node.signals.push({ severity: "notice", message: "x", handler: { id: "bad" } });
		for (const signal of node.signals) {
			// @ts-expect-error An emitted check identity is readonly.
			signal.check = "changed";
			// @ts-expect-error Emitted acceptance guidance is readonly.
			signal.acceptance = "changed";
		}
		// @ts-expect-error Direct emphasis is changed only through annotation methods.
		node.emphasis = { value: "hidden", reason: "x", handler: { id: "bad" } };
		if (node.statistics) {
			// @ts-expect-error Statistics fields are readonly too.
			node.statistics.added = 10;
		}
		// @ts-expect-error Parent navigation is readonly.
		node.parent = node;
		// @ts-expect-error Children cannot be appended.
		node.children.push(node);
		// @ts-expect-error Source sides cannot be reassigned.
		node.current = { kind: "file", path: "x" };
		if (node.current?.codebase) {
			// @ts-expect-error Handler module descriptors are not authoring facts.
			node.current.codebase.analysisHandlers;
		}
	}
	void rejected;
});
test("empty root finalizes to normal and zero counts", () => {
	const base = createWorkspaceTree({ root: "/workspace", codebases: [], repositories: [] });
	const tree = createAnalysisTree(base, { currentHandler: () => ({ id: "test" }), checkActive: () => {} });
	assert.deepEqual([...tree.root.walk()], [tree.root]);
	const final = finalizeAnalysis(tree).nodes.get(".");
	assert.deepEqual(final?.effectiveEmphasis, { value: "normal" });
	assert.deepEqual(final?.rawTotals, { added: 0, removed: 0 });
});

test("owner facts retain stable identity and isolate ancestry and executable declarations", () => {
	const owner = {
		id: "service-guide",
		root: "/workspace",
		guide: "/guides/service",
		parents: ["shared"],
	};
	const base = createWorkspaceTree({ root: "/workspace", codebases: [owner], repositories: [{ path: "." }] });
	base.insert({ repo: ".", path: "a.ts", current: { kind: "file" } });
	const deps = { currentHandler: () => ({ id: "test" }), checkActive: () => {} };
	const first = createAnalysisTree(base, deps);
	const second = createAnalysisTree(base, deps);
	const expected = { id: "service-guide", root: "/workspace", guide: "/guides/service" };
	assert.deepEqual(first.root.current?.codebaseRoot, expected);
	assert.deepEqual(first.nodes.get("a.ts")?.current?.codebase, expected);
	assert.notEqual(first.nodes.get("a.ts")?.current?.codebase, second.nodes.get("a.ts")?.current?.codebase);
	assert.notEqual(first.nodes.get("a.ts")?.current?.codebase, owner);
	assert.deepEqual(owner.parents, ["shared"]);
});

test("classification is node-local, attributed, last-write wins and isolated between runs", () => {
	const base = fixture();
	let identity = { id: "workspace#classifyNode" };
	const deps = { currentHandler: () => identity, checkActive: () => {} };
	const a = createAnalysisTree(base, deps);
	const b = createAnalysisTree(base, deps);
	const target = a.nodes.get("tests");
	assert.ok(target);
	assert.deepEqual(target.classification, { value: "code" });
	a.classify(target, "tests", "directory");
	assert.deepEqual(target.classification, { value: "tests", reason: "directory", handler: identity });
	assert.deepEqual(target.children[0]?.classification, { value: "code" });
	identity = { id: "codebase:local#classifyNode" };
	a.classify(target, "code");
	assert.deepEqual(target.classification, { value: "code", handler: identity });
	assert.deepEqual(b.nodes.get("tests")?.classification, { value: "code" });
	assert.equal("classification" in (base.nodes.get("tests") ?? {}), false);
	assert.throws(() => a.classify(b.root, "docs"), /this run/);
	// @ts-expect-error Runtime callers must not install unknown categories.
	assert.throws(() => a.classify(target, "invalid"), /Invalid classification/);
	assert.deepEqual(target.classification, { value: "code", handler: identity });
	assert.equal("classify" in target, false);
	const final = finalizeAnalysis(a);
	assert.deepEqual(final.nodes.get(".")?.rawTotals, { added: 19, removed: 10 });
	assert.deepEqual(final.nodes.get(".")?.attentionTotals, { added: 19, removed: 10 });
	assert.deepEqual(final.nodes.get(".")?.signalCounts, { notice: 0, warning: 0 });
	function readonly(node: AnalysisNode) {
		// @ts-expect-error Annotation observes classification without assigning it.
		node.classification = { value: "tests" };
		// @ts-expect-error Classification fields are readonly as well.
		node.classification.value = "docs";
	}
	void readonly;
});

test("classifier facts originate before annotation capabilities are attached", () => {
	const tree = createAnalysisTree(fixture(), { currentHandler: () => ({ id: "test" }), checkActive: () => {} });
	const node = tree.nodes.get("destination/moved");
	assert.ok(node);
	// A future annotation method must not silently expand the classifier contract.
	Object.assign(node, {
		futureAnnotation() {
			throw new Error("annotation capability");
		},
	});
	const facts = tree.classificationFacts(node);
	assert.deepEqual(facts, {
		repo: ".",
		path: "destination/moved",
		from: "former/moved",
		kind: "renamed",
		renameContentChanged: true,
		base: node.base,
		current: node.current,
		statistics: node.statistics,
	});
	assert.equal(facts.current, node.current);
	assert.equal(facts.statistics, node.statistics);
	for (const capability of [
		"futureAnnotation",
		"parent",
		"children",
		"walk",
		"warn",
		"classification",
		"emphasis",
		"signals",
	])
		assert.equal(capability in facts, false, capability);
	assert.equal(tree.classificationFacts(node), facts);
	assert.throws(() => tree.classificationFacts({ ...node }), /this run/);
});

test("analysis copies readonly per-file markdown byte facts and never aggregates them", () => {
	const base = createWorkspaceTree({ root: "/workspace", codebases: [], repositories: [{ path: "." }] });
	const samples = [{ base: 120, current: 300 }, { base: null, current: 0 }, null] as const;
	for (const [index, markdownBytes] of samples.entries()) {
		base.insert({
			repo: ".",
			path: `docs/${index}.md`,
			current: { kind: "file" },
			markdownBytes,
			statistics: { added: 1, removed: 0, binary: false },
		});
	}
	const tree = createAnalysisTree(base, { currentHandler: () => ({ id: "test" }), checkActive: () => {} });
	const final = finalizeAnalysis(tree);
	for (const [index, expected] of samples.entries()) {
		const node = tree.nodes.get(`docs/${index}.md`);
		assert.ok(node);
		assert.deepEqual(node.markdownBytes, expected);
		assert.deepEqual(tree.classificationFacts(node).markdownBytes, expected);
		assert.deepEqual(final.nodes.get(node.path)?.node.markdownBytes, expected);
	}
	assert.equal("markdownBytes" in tree.root, false);
	assert.equal("markdownBytes" in (tree.nodes.get("docs") ?? {}), false);
	assert.deepEqual(final.nodes.get(".")?.rawTotals, { added: 3, removed: 0 });
	function rejected(node: AnalysisNode) {
		// @ts-expect-error Markdown byte facts are source owned.
		node.markdownBytes = null;
	}
	void rejected;
});
