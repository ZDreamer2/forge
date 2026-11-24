import { createFilePatch, GitOutputLimitError, type GitProcess } from "../../../../../../lib/git/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import type { TreeNode } from "../../../../../workspace-tree/index.ts";
import { createCurrentFileValidation } from "./current-file-validation.ts";
import type { CollectedChange, Descriptor } from "./types.ts";

/** Parse LF-framed zero-context hunks; CR and BOM belong to the represented payload. */
export function countCharacterDelta(patch: Buffer): number | null {
	const payload: { bytes: Buffer; sign: number; missingLF: boolean }[] = [];
	let offset = 0,
		oldRemaining = 0,
		newRemaining = 0,
		hunks = false;
	let previous: (typeof payload)[number] | undefined;
	let oldEnded = false,
		newEnded = false;
	const metadata: string[] = [];
	let oldEnd = 0,
		newEnd = 0;
	while (offset < patch.length) {
		const end = patch.indexOf(10, offset);
		if (end < 0) throw new Error("Truncated character patch record");
		const record = patch.subarray(offset, end);
		offset = end + 1;
		const marker = record.equals(Buffer.from("\\ No newline at end of file"));
		if (marker) {
			if (!previous || previous.missingLF) throw new Error("Invalid character patch EOF marker");
			if (previous.sign < 0 ? oldRemaining : newRemaining) throw new Error("Premature character patch EOF marker");
			previous.missingLF = true;
			if (previous.sign < 0) oldEnded = true;
			else newEnded = true;
			previous = undefined;
			continue;
		}
		previous = undefined;
		if (record.subarray(0, 3).equals(Buffer.from("@@ "))) {
			if (oldRemaining || newRemaining) throw new Error("Incomplete character patch hunk");
			// Latin-1 preserves arbitrary heading bytes without turning high bytes into LF/CR.
			const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: [^\n]*)?$/.exec(record.toString("latin1"));
			if (!match) throw new Error("Invalid character patch hunk");
			const counts = [Number(match[1]), Number(match[2] ?? 1), Number(match[3]), Number(match[4] ?? 1)];
			if (!counts.every(Number.isSafeInteger)) throw new Error("Invalid character patch range");
			const oldStart = counts[0] as number,
				newStart = counts[2] as number;
			oldRemaining = counts[1] as number;
			newRemaining = counts[3] as number;
			if (oldStart < oldEnd || newStart < newEnd || (oldRemaining && !oldStart) || (newRemaining && !newStart))
				throw new Error("Invalid character patch ordering");
			oldEnd = oldStart + oldRemaining;
			newEnd = newStart + newRemaining;
			if ((!oldRemaining && !newRemaining) || (oldEnded && oldRemaining) || (newEnded && newRemaining))
				throw new Error("Invalid character patch range");
			hunks = true;
			continue;
		}
		if (!hunks) {
			metadata.push(record.toString("latin1"));
			continue;
		}
		const sign = record[0] === 43 ? 1 : record[0] === 45 ? -1 : 0;
		if (!sign || (sign < 0 ? oldEnded || !oldRemaining : newEnded || !newRemaining))
			throw new Error("Invalid character patch payload");
		if (sign < 0) oldRemaining--;
		else newRemaining--;
		previous = { bytes: patch.subarray(end - record.length + 1, end + 1), sign, missingLF: false };
		payload.push(previous);
	}
	if (oldRemaining || newRemaining) throw new Error("Incomplete character patch hunk");
	const framing = metadata.join("\n") + "\n";
	const expected =
		/^diff --git .+\n(?:(?:new file mode [0-7]{6}|deleted file mode [0-7]{6})\n|old mode [0-7]{6}\nnew mode [0-7]{6}\n)?(?:rename from .+\nrename to .+\n)?/;
	const prefix = expected.exec(framing)?.[0];
	if (
		!prefix ||
		framing.slice(prefix.length) !== (hunks ? metadata.slice(-2).join("\n") + "\n" : "") ||
		(hunks && !/^--- .+\n\+\+\+ .+\n$/.test(framing.slice(prefix.length)))
	)
		throw new Error("Invalid character patch metadata");
	let delta = 0;
	for (const { bytes, sign, missingLF } of payload) {
		const represented = missingLF ? bytes.subarray(0, -1) : bytes;
		if (represented.includes(0)) return null;
		let text: string;
		try {
			text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(represented);
		} catch {
			return null;
		}
		for (const _point of text) delta += sign;
	}
	if (!Number.isSafeInteger(delta)) throw new Error("Invalid character delta");
	return delta;
}

interface Deps {
	readonly root: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly git: GitProcess;
}
export function createCharacterDelta(deps: Deps) {
	const validateCurrent = createCurrentFileValidation(deps);
	return async (
		descriptor: Descriptor & { readonly change: CollectedChange },
		node: TreeNode,
		signal?: AbortSignal,
	): Promise<number | null> => {
		const { change, repository } = descriptor;
		const limit = await validateCurrent(descriptor, node, signal);
		// Nonzero raw blob identities establish equality independently of text classification.
		if (change.kind === "renamed" && change.renameContentChanged === false) return 0;
		if (limit || change.statistics.binary) return null;
		try {
			const patch = await createFilePatch(
				deps.git,
				repository.gitRoot,
				{
					baselineOid: change.baseline.oid,
					oldPath: change.from ?? change.path,
					newPath: change.path,
					oldMode: change.oldMode,
					newMode: change.newMode,
					comparison: change.comparison,
					context: 0,
					headerOldPath: node.base?.path ?? node.path,
					headerNewPath: node.path,
				},
				signal,
			);
			if (await validateCurrent(descriptor, node, signal)) return null;
			return countCharacterDelta(patch);
		} catch (error) {
			if (error instanceof GitOutputLimitError) return null;
			throw error;
		}
	};
}
