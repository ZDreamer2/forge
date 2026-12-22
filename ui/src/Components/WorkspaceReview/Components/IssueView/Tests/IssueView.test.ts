import { expect, it } from "vitest";
import { reasonText } from "../Internal/reasonText";

it.each([
	["binary", "binary"],
	["encoding", "UTF-8"],
	["unsafe", "unsafe"],
	["not_regular", "regular file"],
	["unreadable", "Refresh workspace"],
] as const)("explains %s refusals", (reason, text) => {
	expect(reasonText({ status: "unreadable", path: "IssueSpec.md", reason })).toContain(text);
});
