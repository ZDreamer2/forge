import type { IssueDocument } from "@forge/api-contract";
export function reasonText(file: Extract<IssueDocument, { status: "unreadable" }>) {
	if (file.reason === "too_large") return `The file exceeds the limit of ${file.limitBytes} bytes.`;
	return {
		binary: "The file contains binary data.",
		encoding: "The file is not valid UTF-8.",
		unsafe: "The path is unsafe or crosses a repository boundary.",
		not_regular: "The path does not point to a regular file.",
		unreadable: "The file could not be read. Use Refresh workspace to try again.",
	}[file.reason];
}
