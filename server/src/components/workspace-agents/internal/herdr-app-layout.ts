import { validId } from "./identity.ts";

export interface Space {
	readonly id: string;
	readonly folder: string | null | undefined;
	readonly tabs: unknown;
}

interface Tab {
	readonly id: string;
	readonly name: string | null | undefined;
	readonly addresses: readonly string[];
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A bad folder can hide a second match; only the selected space's pane schema matters.
export function readSpaces(document: unknown): Space[] | null {
	if (!record(document) || !Array.isArray(document.spaces)) return null;
	const spaces: Space[] = [];
	for (const space of document.spaces) {
		if (!record(space)) return null;
		const { id, folder, tabs } = space;
		if (!validId(id) || (folder != null && typeof folder !== "string")) return null;
		spaces.push({ id, folder, tabs });
	}
	return spaces;
}

export function readTabs(space: Space): Tab[] | null {
	if (!Array.isArray(space.tabs)) return null;
	let nodes = 0;
	function visit(node: unknown, depth: number, addresses: string[]): boolean {
		if (depth > 32 || ++nodes > 1024 || !record(node)) return false;
		switch (node.type) {
			case "block": {
				const { content } = node;
				if (!record(content)) return false;
				// App 0.1.21 Content is an untagged union; context is the old spelling of tab.
				// Unknown shapes cannot prove that the block is not a terminal.
				const keys = ["terminal", "mod", "tab", "context", "agent"].filter((key) => key in content);
				const [key] = keys;
				if (keys.length !== 1 || !key || !validId(content[key])) return false;
				if (key === "terminal") addresses.push(content[key]);
				return true;
			}
			case "row":
			case "column":
			case "stack":
				return Array.isArray(node.children) && node.children.every((child) => visit(child, depth + 1, addresses));
			default:
				return false;
		}
	}

	const tabs: Tab[] = [];
	for (const tab of space.tabs) {
		if (!record(tab)) return null;
		const { id, name, root } = tab;
		const addresses: string[] = [];
		if (!validId(id) || (name != null && typeof name !== "string") || !visit(root, 1, addresses)) return null;
		tabs.push({ id, name, addresses });
	}
	return tabs;
}
