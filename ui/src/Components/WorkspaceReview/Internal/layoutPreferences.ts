import { type HTMLAttributes, useRef, useState } from "react";

export function readPreference(key: string) {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

export function savePreference(key: string, value: boolean | number | string | undefined) {
	try {
		if (value === undefined) localStorage.removeItem(key);
		else localStorage.setItem(key, String(value));
	} catch {
		// The current session still owns the preference when persistence is blocked.
	}
}

export const narrowViewport = 1000;

export function workspaceBounds(viewport: number) {
	return {
		initial: 244,
		min: 176,
		max: Math.max(176, Math.min(480, viewport - (viewport > narrowViewport ? 760 : 40))),
	};
}

export function changesBounds(available: number) {
	const min = Math.min(240, Math.floor(available * 0.55));
	return {
		initial: Math.max(400, available * 0.38),
		min,
		max: Math.max(min, Math.floor(available - 5 - Math.min(360, available * 0.4))),
	};
}

export function usePaneWidth(key: string, { initial, min, max }: ReturnType<typeof changesBounds>) {
	const [preferred, setPreferred] = useState(() => {
		const saved = Number(readPreference(key));
		return Number.isFinite(saved) && saved > 0 ? saved : undefined;
	});
	const clamp = (value: number) => Math.round(Math.max(min, Math.min(max, value)));
	// Only user adjustments replace the preference. Temporary constraints must be reversible.
	const width = clamp(preferred ?? initial);
	function resize(value?: number) {
		const next = value === undefined ? undefined : clamp(value);
		setPreferred(next);
		savePreference(key, next);
	}

	const offset = useRef(0);
	const divider: HTMLAttributes<HTMLHRElement> = {
		tabIndex: 0,
		"aria-orientation": "vertical",
		"aria-valuemin": min,
		"aria-valuemax": max,
		"aria-valuenow": width,
		onPointerDown(event) {
			// Includes the docked workspace sidebar and the grab point within the divider.
			offset.current = event.clientX - width;
			event.currentTarget.setPointerCapture(event.pointerId);
			event.preventDefault();
		},
		onPointerMove(event) {
			if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.clientX - offset.current);
		},
		onDoubleClick: () => resize(),
		onKeyDown(event) {
			if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
				event.preventDefault();
				resize(width + (event.key === "ArrowLeft" ? -20 : 20));
			}
		},
	};
	return { width, divider };
}
