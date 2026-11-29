export function isLiteralWorkspacePath(path: string): boolean {
	return (
		!path.includes("\\") &&
		!path.includes("\0") &&
		!/^[a-z]:/i.test(path) &&
		path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
	);
}
