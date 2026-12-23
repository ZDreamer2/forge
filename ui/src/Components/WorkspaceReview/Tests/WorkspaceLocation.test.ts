import { expect, it } from "vitest";
import {
	type ComparisonSelection,
	comparisonIdentity,
	issueRoadmap,
	parseAddress,
	workingChanges,
} from "../Internal/comparisonSelection";
import { createWorkspaceLocation } from "../Internal/workspaceLocation";

const key = "forge-workspace-location:v1:/a";
const spec = { kind: "issue", document: "spec" } as const;
const mr = { kind: "gitlab-mr", repository: ".", iid: 42 } as const;

function memoryStorage() {
	const records = new Map<string, string>();
	return {
		getItem: (name: string) => records.get(name) ?? null,
		setItem(name: string, value: string) {
			records.set(name, value);
		},
	};
}

it("reserves the sole resume=1 query for handoff", () => {
	expect(parseAddress({ resume: "1" })).toBe("resume");
	for (const resume of ["", "0", "true", "01", 1, ["1", "1"], ["1", "0"], []]) {
		expect(parseAddress({ resume })).toBeUndefined();
	}
	for (const field of ["path", "view", "comparison", "document", "unknown", "__proto__"]) {
		expect(parseAddress({ resume: "1", [field]: "issue" })).toBeUndefined();
	}
});

it("resets malformed records, including resume loops and invalid comparison keys or paths", () => {
	const storage = memoryStorage();
	const locations = createWorkspaceLocation(storage);
	const empty = locations.read("/a");
	const valid = { lastLocation: { view: "issue" }, issueDocument: "spec", comparisonPaths: {} };
	for (const raw of [
		"{",
		"null",
		"[]",
		"123",
		JSON.stringify({ ...valid, issueDocument: "unknown" }),
		...[{ resume: "1" }, [], { path: ".." }, { view: "issue", path: "." }, { unknown: "1" }].map((lastLocation) =>
			JSON.stringify({ ...valid, lastLocation }),
		),
		...[
			null,
			[],
			{ ["__proto__"]: "a" },
			{ '{"__proto__":"a"}': "a" },
			{ '{"view":"issue"}': "a" },
			{ '{"comparison":"working-changes"}': "a" },
			{ "{}": "C:file" },
			{ "{}": 5 },
			{ [comparisonIdentity(mr)]: "../a" },
		].map((comparisonPaths) => JSON.stringify({ ...valid, comparisonPaths })),
	]) {
		storage.setItem(key, raw);
		expect(locations.read("/a"), raw).toEqual(empty);
	}
});

it("normalizes addresses and keeps literal Git names and issue choices local to each root", () => {
	const storage = memoryStorage();
	const { read, save } = createWorkspaceLocation(storage);
	save("/a", mr, "C:file");
	save("/b", issueRoadmap);
	save("/a", spec);
	expect(read("/a").comparisonPaths).toEqual({ [comparisonIdentity(mr)]: "C:file" });
	save("/a", workingChanges, "123");
	expect(read("/a").issueDocument).toBe("spec");
	expect(read("/a").lastLocation).toEqual({ destination: workingChanges, path: "123" });
	expect(JSON.parse(storage.getItem(key) ?? "null").lastLocation).toEqual({ path: "123" });
	expect(read("/b")).toEqual({
		lastLocation: { destination: issueRoadmap },
		issueDocument: "roadmap",
		comparisonPaths: {},
	});
});

it("evicts the least recently visited of 51 selected comparisons", () => {
	const { read, save } = createWorkspaceLocation(memoryStorage());
	const plan = (id: number): ComparisonSelection => ({ kind: "chunk-plan", planPath: `${id}/ChunkPlan.md` });
	for (let id = 1; id <= 50; id++) save("/a", plan(id), "a");
	save("/a", plan(1), "b");
	save("/a", plan(51), "c");
	const { comparisonPaths } = read("/a");
	expect(Object.keys(comparisonPaths)).toHaveLength(50);
	expect(comparisonPaths[comparisonIdentity(plan(1))]).toBe("b");
	expect(comparisonPaths[comparisonIdentity(plan(2))]).toBeUndefined();
	expect(comparisonPaths[comparisonIdentity(plan(51))]).toBe("c");
});

it("prefers unsaved changes over stale readable data until writes recover", () => {
	const storage = memoryStorage();
	const other = createWorkspaceLocation(storage);
	let full = false;
	const { read, save } = createWorkspaceLocation({
		getItem: storage.getItem,
		setItem(name, value) {
			if (full) throw new DOMException("Full", "QuotaExceededError");
			storage.setItem(name, value);
		},
	});
	save("/a", workingChanges, "old");
	full = true;
	save("/a", workingChanges, "new");
	save("/a", spec);
	expect(read("/a").comparisonPaths).toEqual({ "{}": "new" });
	expect(other.read("/a").lastLocation.path).toBe("old");
	full = false;
	save("/a", mr);
	expect(other.read("/a").issueDocument).toBe("spec");
	other.save("/a", workingChanges, "live");
	expect(read("/a").lastLocation.path).toBe("live");
});
