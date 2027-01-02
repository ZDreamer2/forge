import { FILE_CONTENT_LIMIT, GitOutputLimitError } from "../../../lib/git/index.ts";
import type { TreeNode } from "../../workspace-tree/index.ts";
import type { MaterializedComparison, ObservationSide, ScopedMaterializedComparison } from "./comparison-source.ts";
import { decodeTextContent } from "./text-content.ts";

export interface FileReader {
	size(node: TreeNode, side: ObservationSide, signal: AbortSignal): Promise<number>;
	/** Check the size before acquiring bytes and enforce the cap during acquisition. */
	read(node: TreeNode, side: ObservationSide, maxBytes: number, signal: AbortSignal): Promise<Buffer>;
}

type Scope = (materialized: MaterializedComparison, reader?: FileReader) => ScopedMaterializedComparison;

function fileAccess(reader: FileReader | undefined, node: TreeNode, side: ObservationSide) {
	if (!reader) return { kind: "unavailable", reason: "synthetic" } as const;
	if (!node[side]) return { kind: "unavailable", reason: "absent" } as const;
	if (node[side].kind !== "file") return { kind: "unavailable", reason: "non_file" } as const;
	return reader;
}

export async function withFileObservations<T>(
	signal: AbortSignal,
	run: (scope: Scope) => Promise<T>,
	closedError = () => new Error("File observation scope is closed"),
): Promise<T> {
	let closed = false;
	const scope: Scope = (materialized, reader) => {
		// The tree still permits insertion; only nodes present at materialization authorize reads.
		const members = new Set(materialized.tree.nodes.values());
		function validate(node: TreeNode, call: AbortSignal) {
			call.throwIfAborted();
			if (closed) throw closedError();
			signal.throwIfAborted();
			if (!members.has(node)) throw new TypeError("Node is not in this materialized comparison");
			return call === signal ? signal : AbortSignal.any([signal, call]);
		}
		return {
			...materialized,
			synthetic: !reader,
			async currentByteSize(node, call) {
				return materialized.currentByteSize(node, validate(node, call));
			},
			async byteSize(node, side, call) {
				const active = validate(node, call);
				const access = fileAccess(reader, node, side);
				if ("kind" in access) return access;
				return { kind: "bytes", bytes: await access.size(node, side, active) };
			},
			async readText(node, side, { signal: call, maxBytes = FILE_CONTENT_LIMIT }) {
				const active = validate(node, call);
				if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new TypeError("Invalid maxBytes");
				const limitBytes = Math.min(maxBytes, FILE_CONTENT_LIMIT);
				const access = fileAccess(reader, node, side);
				if ("kind" in access) return access;
				if (node.statistics?.binary) return { kind: "unavailable", reason: "binary" };
				try {
					const bytes = await access.read(node, side, limitBytes, active);
					active.throwIfAborted();
					const decoded = decodeTextContent(bytes);
					return decoded.kind === "text"
						? { ...decoded, bytes: bytes.length }
						: { kind: "unavailable", reason: decoded.reason, bytes: bytes.length };
				} catch (error) {
					active.throwIfAborted();
					if (error instanceof GitOutputLimitError) return { kind: "unavailable", reason: "too_large", limitBytes };
					throw error;
				}
			},
		};
	};
	// Historical cancellation can settle run before the consumer callback unwinds.
	try {
		signal.throwIfAborted();
		return await run(scope);
	} finally {
		closed = true;
	}
}
