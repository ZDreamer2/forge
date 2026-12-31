import { useEffect, useRef } from "react";
import { applyHostParams } from "./comparisonSelection";

type RemoteWindowNavigationOptions = {
	remoteWindow: string | undefined;
	sidebarHidden?: boolean | undefined;
	workspaceName: string | undefined;
	resuming: boolean;
	invalidSelection: boolean;
	onSameOriginNavigate?: ((search: Record<string, string>) => void) | undefined;
	navigateLocation?: ((url: string) => void) | undefined;
};

function isAllowedRemoteWindowTarget(target: URL): boolean {
	if (target.pathname !== "/" || target.username || target.password) return false;
	if (target.origin === window.location.origin) return true;
	return target.protocol === "http:" && target.hostname === "127.0.0.1" && Boolean(target.port);
}

export function useRemoteWindowNavigation({
	remoteWindow,
	sidebarHidden = false,
	workspaceName,
	resuming,
	invalidSelection,
	onSameOriginNavigate,
	navigateLocation = (url) => window.location.assign(url),
}: RemoteWindowNavigationOptions) {
	const stateRef = useRef({ sidebarHidden, resuming, invalidSelection, onSameOriginNavigate, navigateLocation });
	stateRef.current = { sidebarHidden, resuming, invalidSelection, onSameOriginNavigate, navigateLocation };

	useEffect(() => {
		if (!remoteWindow) return;
		const previousTitle = document.title;
		document.title = workspaceName ? `Forge [${remoteWindow}] — ${workspaceName}` : `Forge [${remoteWindow}]`;
		return () => {
			document.title = previousTitle;
		};
	}, [remoteWindow, workspaceName]);

	useEffect(() => {
		if (!remoteWindow || typeof EventSource === "undefined") return;
		const source = new EventSource(`/api/remote-window/events?window=${encodeURIComponent(remoteWindow)}`);
		const onNavigate = (event: MessageEvent<string>) => {
			let payload: unknown;
			try {
				payload = JSON.parse(event.data);
			} catch {
				return;
			}
			if (payload === null || typeof payload !== "object" || typeof (payload as { url?: unknown }).url !== "string") {
				return;
			}
			let target: URL;
			try {
				target = new URL((payload as { url: string }).url);
			} catch {
				return;
			}
			if (!isAllowedRemoteWindowTarget(target)) return;
			const current = stateRef.current;
			applyHostParams(target.searchParams, { remoteWindow, sidebarHidden: current.sidebarHidden });
			if (target.origin === window.location.origin) {
				if (target.searchParams.get("resume") === "1" && !current.resuming && !current.invalidSelection) {
					return;
				}
				if (current.onSameOriginNavigate) {
					current.onSameOriginNavigate(Object.fromEntries(target.searchParams.entries()));
					return;
				}
			}
			current.navigateLocation(target.toString());
		};
		source.addEventListener("navigate", onNavigate as EventListener);
		return () => {
			source.removeEventListener("navigate", onNavigate as EventListener);
			source.close();
		};
	}, [remoteWindow]);
}
