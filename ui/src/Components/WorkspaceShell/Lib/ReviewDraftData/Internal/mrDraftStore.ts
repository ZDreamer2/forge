import type { GitLabMrSelection } from "@forge/api-contract";
import {
	createDraftStorage,
	type Draft,
	type DraftStorage,
	hasContent,
	mergeDraft,
	put,
	validComment,
	type Warning,
} from "./draftCore";
import type { ReviewComment } from "./reviewAnchor";

type Snapshot = Draft & { bound: boolean; suspended: boolean; sending: false; warning: Warning | undefined };
const empty: Draft = { comments: [], overallMessage: "" };

export function createMrDraftStore({ repository, iid }: GitLabMrSelection, storage?: DraftStorage) {
	const persistence = createDraftStorage(storage);
	const listeners = new Set<() => void>();
	let key: string | undefined;
	let draft = empty;
	let snapshot: Snapshot = { ...empty, bound: false, suspended: false, sending: false, warning: undefined };

	function accepts({ comparison }: ReviewComment) {
		return comparison.kind === "gitlab-mr" && comparison.repository === repository && comparison.iid === iid;
	}
	function publish(kind?: Warning["kind"]) {
		const suspended = kind === "checkout-mismatch";
		snapshot = {
			...(suspended ? empty : draft),
			bound: !!key,
			suspended,
			sending: false,
			warning: persistence.warning(kind),
		};
		for (const listener of listeners) listener();
	}
	function hydrate(name: string) {
		const saved = persistence.read(name, accepts);
		if (saved) draft = mergeDraft(saved, draft);
	}
	function save() {
		if (key && !persistence.hydrated) hydrate(key);
		publish(persistence.write(key, draft));
	}
	function bind(root: string) {
		if (!root || snapshot.suspended) return;
		const name = `forge-mr-review-draft:v1:${JSON.stringify([root, repository, iid])}`;
		if (key === name) return;
		if (key) return suspend();
		key = name;
		const pending = hasContent(draft);
		hydrate(name);
		if (pending) save();
		else publish(persistence.hydrated ? undefined : "unavailable");
	}
	function suspend() {
		if (!snapshot.suspended) publish("checkout-mismatch");
	}
	function remove(id: string) {
		if (snapshot.suspended) return;
		const comments = draft.comments.filter((item) => item.id !== id);
		if (comments.length === draft.comments.length) return;
		draft = { ...draft, comments };
		save();
	}
	function upsert(comment: ReviewComment) {
		if (snapshot.suspended || !accepts(comment)) return;
		if (!comment.text.trim()) return remove(comment.id);
		if (!validComment(comment)) return;
		draft = { ...draft, comments: put(draft.comments, comment).comments };
		save();
	}
	function setOverallMessage(overallMessage: string) {
		if (snapshot.suspended || overallMessage === draft.overallMessage) return;
		draft = { ...draft, overallMessage };
		save();
	}
	return {
		kind: "gitlab-mr" as const,
		repository,
		iid,
		bind,
		suspend,
		upsert,
		remove,
		setOverallMessage,
		getSnapshot: () => snapshot,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
