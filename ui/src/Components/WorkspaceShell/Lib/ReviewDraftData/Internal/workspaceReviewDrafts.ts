import type { GitLabMrSelection } from "@forge/api-contract";
import type { Warning } from "./draftCore";
import { createMrDraftStore } from "./mrDraftStore";
import { createReviewDraftStore } from "./reviewDraftStorage";

export type MrDraftStore = ReturnType<typeof createMrDraftStore>;
export type ReviewDraftStore = ReturnType<typeof createReviewDraftStore>;
export type ActiveReviewDraft = ReviewDraftStore | MrDraftStore;
type ScopedWarning = { store: ActiveReviewDraft; warning: Warning };

export function createWorkspaceReviewDrafts(...args: Parameters<typeof createReviewDraftStore>) {
	const local = createReviewDraftStore(...args);
	const mrs = new Map<string, MrDraftStore>();
	const listeners = new Set<() => void>();
	let warnings: readonly ScopedWarning[] = [];

	function track(store: ActiveReviewDraft) {
		store.subscribe(() => {
			const { warning } = store.getSnapshot();
			const previous = warnings.find((entry) => entry.store === store);
			if (previous?.warning === warning) return;
			const next = warnings.filter((entry) => entry.store !== store);
			if (warning && (store === local || warning.kind !== "checkout-mismatch")) next.push({ store, warning });
			warnings = next;
			for (const listener of listeners) listener();
		});
	}
	// Local checkout verification can detect a mismatch before the shell's next Refresh.
	local.subscribe(() => {
		if (local.getSnapshot().suspended) for (const store of mrs.values()) store.suspend();
	});
	track(local);

	function mr(selection: GitLabMrSelection) {
		const id = JSON.stringify([selection.repository, selection.iid]);
		let store = mrs.get(id);
		if (!store) {
			store = createMrDraftStore(selection, args[0]);
			mrs.set(id, store);
			if (local.getSnapshot().suspended) store.suspend();
			else track(store);
		}
		return store;
	}
	function bind(root: string) {
		local.bind(root);
		// Render can allocate another scope after the first bind. Only the layout effect reads storage.
		if (!local.getSnapshot().suspended) for (const store of mrs.values()) store.bind(root);
	}
	return {
		local,
		mr,
		bind,
		getWarnings: () => warnings,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
