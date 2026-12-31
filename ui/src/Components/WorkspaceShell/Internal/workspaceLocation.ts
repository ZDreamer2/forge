import {
	comparisonIdentity,
	type Destination,
	destinationSearchFields,
	type IssueSelection,
	parseAddress,
	type ReviewLocation,
	workingChanges,
} from "./comparisonSelection";

type WorkspaceLocation = {
	lastLocation: ReviewLocation;
	issueDocument: IssueSelection["document"];
	comparisonPaths: Record<string, string>;
};

const comparisonLimit = 50;

function initialLocation(): WorkspaceLocation {
	return {
		lastLocation: { destination: workingChanges },
		issueDocument: "roadmap",
		comparisonPaths: Object.create(null),
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function decode(value: unknown): WorkspaceLocation | undefined {
	if (!isRecord(value) || !isRecord(value.lastLocation) || !isRecord(value.comparisonPaths)) return;
	const { issueDocument } = value;
	if (issueDocument !== "roadmap" && issueDocument !== "spec") return;
	const lastLocation = parseAddress(value.lastLocation);
	if (!lastLocation || lastLocation === "resume") return;

	const comparisonPaths: Record<string, string> = Object.create(null);
	const entries = Object.entries(value.comparisonPaths);
	if (entries.length > comparisonLimit) return;
	for (const [identity, path] of entries) {
		const fields: unknown = JSON.parse(identity);
		if (!isRecord(fields) || typeof path !== "string") return;
		// The comparison kind determines whether a literal Git path is allowed.
		const location = parseAddress({ ...fields, path });
		if (!location || location === "resume" || location.destination.kind === "issue") return;
		if (comparisonIdentity(location.destination) !== identity) return;
		comparisonPaths[identity] = path;
	}
	return { lastLocation, issueDocument, comparisonPaths };
}

export function createWorkspaceLocation(storage?: Pick<Storage, "getItem" | "setItem">) {
	// Quota failures can leave a readable but stale record behind.
	const unsaved = new Map<string, WorkspaceLocation>();
	function read(root: string): WorkspaceLocation {
		const pending = unsaved.get(root);
		if (pending) return pending;
		try {
			const raw = (storage ?? globalThis.localStorage).getItem(`forge-workspace-location:v1:${root}`);
			if (raw) return decode(JSON.parse(raw)) ?? initialLocation();
		} catch {
			// Blocked storage and malformed JSON both start at Working Changes.
		}
		return initialLocation();
	}

	function save(root: string, destination: Destination, path?: string) {
		const location = read(root);
		location.lastLocation = { destination, path };
		if (destination.kind === "issue") location.issueDocument = destination.document;
		else {
			const { comparisonPaths } = location;
			const identity = comparisonIdentity(destination);
			// Reinsert to move the selection to the newest end of JSON property order.
			delete comparisonPaths[identity];
			if (path !== undefined) comparisonPaths[identity] = path;
			const identities = Object.keys(comparisonPaths);
			if (identities.length > comparisonLimit && identities[0]) delete comparisonPaths[identities[0]];
		}
		try {
			const raw = JSON.stringify({ ...location, lastLocation: destinationSearchFields(destination, path) });
			(storage ?? globalThis.localStorage).setItem(`forge-workspace-location:v1:${root}`, raw);
			unsaved.delete(root);
		} catch {
			unsaved.set(root, location);
		}
	}

	return { read, save };
}
