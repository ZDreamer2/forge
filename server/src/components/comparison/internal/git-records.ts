export function decodeGitText(bytes: Buffer): string {
	return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

export function readGitRecords(bytes: Buffer): string[] {
	if (!bytes.length) return [];
	if (bytes.at(-1) !== 0) throw new Error("Git returned truncated NUL records");
	return decodeGitText(bytes.subarray(0, -1)).split("\0");
}
