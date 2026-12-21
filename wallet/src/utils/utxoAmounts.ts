import type { Utxo } from '../types/api';
import type { UtxoGroup } from '../types/utxo';

export type UtxoAmountDisplay = 'standard' | 'raw';

// TBCNODE's TBCCOIN is 1,000,000 raw units, not Bitcoin's 100,000,000.
// Keep native single-output and group-total displays on the same protocol unit.
const NATIVE_TBC_DECIMALS = 6;

// Values returned as unsafe JS numbers may already have been rounded by JSON
// parsing, so do not present an apparently exact total in that case.
function parseUnits(value: unknown): bigint | null {
	if (typeof value === 'number') {
		return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
	}
	if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
	return null;
}

function tokenDecimals(value: unknown): number | null {
	const parsed = parseUnits(value);
	return parsed !== null && parsed <= 255n ? Number(parsed) : null;
}

function formatUnits(value: bigint, decimals: number): string {
	const digits = value.toString().padStart(decimals + 1, '0');
	const integer = decimals ? digits.slice(0, -decimals) : digits;
	const fraction = decimals ? digits.slice(-decimals).replace(/0+$/, '') : '';
	const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	return fraction ? `${grouped}.${fraction}` : grouped;
}

/** Returns a precise human-readable amount, or null when it cannot be established. */
export function getUtxoOutputAmount(group: UtxoGroup, output: Utxo, display: UtxoAmountDisplay = 'standard'): string | null {
	const native = group.id === 'native';
	const amount = parseUnits(native ? output.value ?? output.satoshis : output.ft_value);
	if (display === 'raw') return amount === null ? null : formatUnits(amount, 0);
	const decimals = native ? NATIVE_TBC_DECIMALS : tokenDecimals(output.decimal);
	return amount === null || decimals === null ? null : formatUnits(amount, decimals);
}

/** Sums only one asset's units. Token-attached TBC is deliberately excluded. */
export function getUtxoGroupTotal(group: UtxoGroup, display: UtxoAmountDisplay = 'standard'): string | null {
	if (group.outputs.length === 0) return '0';
	const native = group.id === 'native';
	let total = 0n;
	let decimals: number | null = native ? NATIVE_TBC_DECIMALS : null;
	for (const output of group.outputs) {
		const amount = parseUnits(native ? output.value ?? output.satoshis : output.ft_value);
		if (amount === null) return null;
		if (display === 'raw') {
			// Missing precision does not prevent summing raw units, but conflicting
			// or malformed supplied precision makes the group unsafe to aggregate.
			if (!native && output.decimal !== undefined && output.decimal !== null) {
				const suppliedDecimals = tokenDecimals(output.decimal);
				if (suppliedDecimals === null || (decimals !== null && decimals !== suppliedDecimals)) return null;
				decimals = suppliedDecimals;
			}
			total += amount;
			continue;
		}
		const outputDecimals = native ? NATIVE_TBC_DECIMALS : tokenDecimals(output.decimal);
		if (outputDecimals === null || (decimals !== null && decimals !== outputDecimals)) return null;
		decimals = outputDecimals;
		total += amount;
	}
	return display === 'raw' ? formatUnits(total, 0) : decimals === null ? null : formatUnits(total, decimals);
}
