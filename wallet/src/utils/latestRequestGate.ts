export function createLatestRequestGate() {
	let current = 0;
	return {
		begin() { current += 1; return current; },
		isCurrent(epoch: number) { return epoch === current; },
		invalidate() { current += 1; },
	};
}
