// Identity fields must round-trip unchanged; truncating them could alias recipients.
export function validId(value: unknown): value is string {
	return (
		typeof value === "string" && value.length <= 256 && !!value.trim() && !/\p{Cc}/u.test(value) && value.isWellFormed()
	);
}
