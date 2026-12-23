import { type MouseEvent, useLayoutEffect, useRef, useState } from "react";
import { comparisonIdentity, type Destination, destinationSearchFields } from "./comparisonSelection";
import { createWorkspaceLocation } from "./workspaceLocation";

export type DestinationChange = (next: Destination, options?: { path?: string | undefined; replace?: boolean }) => void;

type Navigation = {
	address: string | undefined;
	destination: Destination;
	selectedPath: string | undefined;
	invalid: boolean;
	resuming: boolean;
	root: string | undefined;
	pending: boolean;
	onDestinationChange: DestinationChange | undefined;
};

function locationKey(destination: Destination, path?: string) {
	return JSON.stringify(destinationSearchFields(destination, path));
}

export function useWorkspaceNavigation({
	address,
	destination,
	selectedPath,
	invalid,
	resuming,
	root,
	pending,
	onDestinationChange,
}: Navigation) {
	const [locations] = useState(() => createWorkspaceLocation());
	const binding = useRef<string | null | undefined>(undefined);
	const deferred = useRef<{ address: string | undefined; next: Destination } | undefined>(undefined);
	const replacing = useRef(false);
	const fallback = useRef<{ from: string | undefined; target: string } | undefined>(undefined);
	const recorded = useRef<string | undefined>(undefined);
	const current = invalid || resuming ? undefined : locationKey(destination, selectedPath);

	function cancelReturn() {
		deferred.current = undefined;
	}

	function navigate(next: Destination, path?: string) {
		cancelReturn();
		const target = locationKey(next, path);
		if (current === target) return;
		// An unverified overview must not erase a remembered file when identity is retried.
		fallback.current = !root && next.kind !== "issue" && !path ? { from: address, target } : undefined;
		// The router may commit after another query update. Claim this handoff synchronously.
		if (resuming) replacing.current = true;
		onDestinationChange?.(next, { path, replace: resuming });
	}

	function choose(next: Destination) {
		if (!resuming && pending && !root) {
			deferred.current = { address, next };
			return;
		}
		if (root && binding.current === root) {
			const saved = locations.read(root);
			if (next.kind === "issue") navigate({ kind: "issue", document: saved.issueDocument });
			else navigate(next, saved.comparisonPaths[comparisonIdentity(next)]);
		} else {
			navigate(next);
		}
	}

	useLayoutEffect(() => {
		// A port can start serving a different checkout while this document is still alive.
		// null suspends persistence even if another Refresh reports the original root again.
		if (root && binding.current !== root) binding.current = binding.current === undefined ? root : null;
		if (deferred.current?.address !== address) cancelReturn();
		if (resuming) {
			recorded.current = undefined;
			if (root && !replacing.current) {
				if (binding.current !== root) return;
				const saved = locations.read(root).lastLocation;
				navigate(saved.destination, saved.path);
			}
			return;
		}
		replacing.current = false;
		if (fallback.current && fallback.current.from !== address && fallback.current.target !== current) {
			fallback.current = undefined;
		}
		if (recorded.current !== current) {
			recorded.current = undefined;
			if (root && binding.current === root && current) {
				// Retry leaves the visible overview alone. The next handoff should resume
				// this comparison with its remembered file, even if another view was saved before.
				const path =
					fallback.current?.target === current && destination.kind !== "issue"
						? locations.read(root).comparisonPaths[comparisonIdentity(destination)]
						: selectedPath;
				locations.save(root, destination, path);
				if (fallback.current?.target === current) fallback.current = undefined;
				recorded.current = current;
			}
		}
		if (deferred.current && !pending) {
			const { next } = deferred.current;
			cancelReturn();
			choose(next);
		}
	});

	function onWorkspaceClick(event: MouseEvent<HTMLAnchorElement>) {
		if (
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey ||
			event.currentTarget.getAttribute("aria-current") !== "page" ||
			binding.current === null
		)
			return false;
		if (invalid) {
			if (!root || binding.current !== root) return false;
			const saved = locations.read(root).lastLocation;
			navigate(saved.destination, saved.path);
		}
		event.preventDefault();
		cancelReturn();
		return true;
	}

	return { choose, navigate, cancelReturn, onWorkspaceClick };
}
