import {
	encodeAbiParameters,
	getAddress,
	hashTypedData,
	isAddress,
	isAddressEqual,
	keccak256,
	recoverTypedDataAddress,
	stringToHex,
	zeroAddress,
	type Address,
	type Hex,
} from 'viem';
import {
	MARKET_REPORT_V1_POLICY,
	type MarketReportV1Status,
} from '../../../shared/src/config/market';

const UINT64_MAX = (1n << 64n) - 1n;
const UINT192_MAX = (1n << 192n) - 1n;
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;

export const MARKET_REPORT_V1_TYPES = {
	MarketReport: [
		{ name: 'schemaId', type: 'bytes32' },
		{ name: 'pairId', type: 'bytes32' },
		{ name: 'formulaId', type: 'bytes32' },
		{ name: 'qualityPolicyId', type: 'bytes32' },
		{ name: 'signerSetId', type: 'bytes32' },
		{ name: 'roundId', type: 'uint64' },
		{ name: 'observedAt', type: 'uint64' },
		{ name: 'issuedAt', type: 'uint64' },
		{ name: 'expiresAt', type: 'uint64' },
		{ name: 'price', type: 'uint192' },
		{ name: 'decimals', type: 'uint8' },
		{ name: 'status', type: 'uint8' },
		{ name: 'sourceCount', type: 'uint8' },
		{ name: 'acceptedSourceCount', type: 'uint8' },
		{ name: 'evidenceHash', type: 'bytes32' },
	],
} as const;

export interface MarketReportV1Context {
	chainId: number;
	verifyingContract: Address;
}

export interface MarketReportV1Input {
	status: MarketReportV1Status;
	price: string | null;
	roundId: bigint;
	/** Oldest accepted source timestamp committed by the frozen evidence. */
	observedAt: bigint;
	issuedAt: bigint;
	expiresAt: bigint;
	acceptedSourceCount: number;
	evidenceHash: Hex;
}

export interface MarketReportV1Message {
	schemaId: Hex;
	pairId: Hex;
	formulaId: Hex;
	qualityPolicyId: Hex;
	signerSetId: Hex;
	roundId: bigint;
	observedAt: bigint;
	issuedAt: bigint;
	expiresAt: bigint;
	price: bigint;
	decimals: number;
	status: number;
	sourceCount: number;
	acceptedSourceCount: number;
	evidenceHash: Hex;
}

export interface MarketOracleSigner {
	keyId: string;
	address: Address;
}

export interface MarketReportV1Attestation {
	keyId: string;
	signature: Hex;
}

export interface MarketReportConsumerState {
	nowSeconds: bigint;
	lastAcceptedRoundId: bigint | null;
}

function policyId(value: string) {
	return keccak256(stringToHex(value));
}

export const MARKET_REPORT_V1_IDS = {
	schemaId: policyId(MARKET_REPORT_V1_POLICY.schemaVersion),
	pairId: policyId(MARKET_REPORT_V1_POLICY.pair),
	formulaId: policyId(MARKET_REPORT_V1_POLICY.formulaVersion),
	qualityPolicyId: policyId(MARKET_REPORT_V1_POLICY.qualityPolicyVersion),
} as const;

function bytes32(value: Hex, field: string) {
	if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`${field} must be exactly 32 bytes.`);
	if (value.toLowerCase() === ZERO_BYTES32) throw new Error(`${field} must not be zero.`);
	return value.toLowerCase() as Hex;
}

function uint64(value: bigint, field: string) {
	if (value < 0n || value > UINT64_MAX) throw new Error(`${field} is outside uint64.`);
	return value;
}

function canonicalKeyId(value: string) {
	const keyId = value.trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(keyId)) throw new Error('Oracle signer key ID is invalid.');
	return keyId;
}

function domain(context: MarketReportV1Context) {
	if (!Number.isSafeInteger(context.chainId) || context.chainId <= 0) throw new Error('Oracle report chain ID is invalid.');
	if (!isAddress(context.verifyingContract, { strict: true }) || isAddressEqual(context.verifyingContract, zeroAddress)) {
		throw new Error('Oracle report verifier contract is invalid.');
	}
	return {
		name: MARKET_REPORT_V1_POLICY.domainName,
		version: MARKET_REPORT_V1_POLICY.domainVersion,
		chainId: context.chainId,
		verifyingContract: getAddress(context.verifyingContract),
	} as const;
}

/** Convert a plain positive decimal string to an exact unsigned fixed-point integer. */
export function marketDecimalToUnits(value: string, decimals = MARKET_REPORT_V1_POLICY.priceDecimals) {
	if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 36) throw new Error('Market price decimals are invalid.');
	const normalized = value.trim();
	const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(normalized);
	if (!match) throw new Error('Market price must be a plain decimal string.');
	const fraction = match[2] ?? '';
	if (fraction.length > decimals) throw new Error(`Market price has more than ${decimals} decimal places.`);
	const units = BigInt(match[1]) * 10n ** BigInt(decimals)
		+ BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0');
	if (units <= 0n) throw new Error('Market price must be positive.');
	if (units > UINT192_MAX) throw new Error('Market price is outside uint192.');
	return units;
}

export function buildMarketReportV1(
	input: MarketReportV1Input,
	allowedSigners: readonly MarketOracleSigner[],
): MarketReportV1Message {
	const roundId = uint64(input.roundId, 'roundId');
	const observedAt = uint64(input.observedAt, 'observedAt');
	const issuedAt = uint64(input.issuedAt, 'issuedAt');
	const expiresAt = uint64(input.expiresAt, 'expiresAt');
	if (observedAt > issuedAt || issuedAt >= expiresAt) throw new Error('Expected observedAt <= issuedAt < expiresAt.');
	if (issuedAt - observedAt > BigInt(MARKET_REPORT_V1_POLICY.maxObservationAgeSeconds)) {
		throw new Error('Oracle report observation is older than the configured maximum.');
	}
	if (expiresAt - issuedAt > BigInt(MARKET_REPORT_V1_POLICY.maxValiditySeconds)) {
		throw new Error('Oracle report validity exceeds the configured maximum.');
	}
	if (roundId !== issuedAt / BigInt(MARKET_REPORT_V1_POLICY.cadenceSeconds)) {
		throw new Error('Oracle round ID must equal the issued-at epoch-minute bucket.');
	}
	if (!Number.isSafeInteger(input.acceptedSourceCount)
		|| input.acceptedSourceCount < 0
		|| input.acceptedSourceCount > MARKET_REPORT_V1_POLICY.requiredSourceCount) {
		throw new Error('Accepted market source count is invalid.');
	}

	const available = input.status === 'available';
	if (!available && input.status !== 'suspended') throw new Error('Oracle report status is invalid.');
	if (available && input.acceptedSourceCount !== MARKET_REPORT_V1_POLICY.requiredSourceCount) {
		throw new Error('An available Oracle report requires every configured source.');
	}
	if (!available && input.acceptedSourceCount === MARKET_REPORT_V1_POLICY.requiredSourceCount) {
		throw new Error('A suspended Oracle report must identify at least one rejected source.');
	}
	if (available !== (input.price !== null)) throw new Error('Only an available Oracle report may carry a price.');

	return {
		...MARKET_REPORT_V1_IDS,
		signerSetId: deriveMarketReportV1SignerSetId(allowedSigners),
		roundId,
		observedAt,
		issuedAt,
		expiresAt,
		price: input.price === null ? 0n : marketDecimalToUnits(input.price),
		decimals: MARKET_REPORT_V1_POLICY.priceDecimals,
		status: available ? 1 : 2,
		sourceCount: MARKET_REPORT_V1_POLICY.requiredSourceCount,
		acceptedSourceCount: input.acceptedSourceCount,
		evidenceHash: bytes32(input.evidenceHash, 'evidenceHash'),
	};
}

export function hashMarketReportV1(context: MarketReportV1Context, report: MarketReportV1Message) {
	validateMarketReportV1(report);
	return hashTypedData({
		domain: domain(context),
		types: MARKET_REPORT_V1_TYPES,
		primaryType: 'MarketReport',
		message: report,
	});
}

export function marketReportV1TypedData(context: MarketReportV1Context, report: MarketReportV1Message) {
	validateMarketReportV1(report);
	return {
		domain: domain(context),
		types: MARKET_REPORT_V1_TYPES,
		primaryType: 'MarketReport' as const,
		message: report,
	};
}

export function validateMarketReportV1(report: MarketReportV1Message) {
	if (report.schemaId.toLowerCase() !== MARKET_REPORT_V1_IDS.schemaId.toLowerCase()
		|| report.pairId.toLowerCase() !== MARKET_REPORT_V1_IDS.pairId.toLowerCase()
		|| report.formulaId.toLowerCase() !== MARKET_REPORT_V1_IDS.formulaId.toLowerCase()
		|| report.qualityPolicyId.toLowerCase() !== MARKET_REPORT_V1_IDS.qualityPolicyId.toLowerCase()) {
		throw new Error('Oracle report policy identity does not match market-report-v1.');
	}
	bytes32(report.signerSetId, 'signerSetId');
	bytes32(report.evidenceHash, 'evidenceHash');
	uint64(report.roundId, 'roundId');
	uint64(report.observedAt, 'observedAt');
	uint64(report.issuedAt, 'issuedAt');
	uint64(report.expiresAt, 'expiresAt');
	if (report.observedAt > report.issuedAt || report.issuedAt >= report.expiresAt) throw new Error('Oracle report time order is invalid.');
	if (report.issuedAt - report.observedAt > BigInt(MARKET_REPORT_V1_POLICY.maxObservationAgeSeconds)) {
		throw new Error('Oracle report observation is too old at issuance.');
	}
	if (report.expiresAt - report.issuedAt > BigInt(MARKET_REPORT_V1_POLICY.maxValiditySeconds)) throw new Error('Oracle report validity is too long.');
	if (report.roundId !== report.issuedAt / BigInt(MARKET_REPORT_V1_POLICY.cadenceSeconds)) throw new Error('Oracle report round is not its issued-at epoch-minute bucket.');
	if (report.decimals !== MARKET_REPORT_V1_POLICY.priceDecimals
		|| report.sourceCount !== MARKET_REPORT_V1_POLICY.requiredSourceCount
		|| !Number.isSafeInteger(report.acceptedSourceCount)
		|| report.acceptedSourceCount < 0
		|| report.acceptedSourceCount > report.sourceCount) {
		throw new Error('Oracle report numeric policy fields are invalid.');
	}
	if (report.price < 0n || report.price > UINT192_MAX) throw new Error('Oracle report price is outside uint192.');
	if (report.status === 1) {
		if (report.price === 0n || report.acceptedSourceCount !== report.sourceCount) throw new Error('Available Oracle report invariants are invalid.');
	} else if (report.status === 2) {
		if (report.price !== 0n || report.acceptedSourceCount >= report.sourceCount) throw new Error('Suspended Oracle report invariants are invalid.');
	} else {
		throw new Error('Oracle report status is invalid.');
	}
	return report;
}

function validateSignerSet(signers: readonly MarketOracleSigner[]) {
	if (signers.length !== MARKET_REPORT_V1_POLICY.signerCount) throw new Error('Oracle signer set must contain exactly three signers.');
	const keyIds = new Set<string>();
	const addresses = new Set<string>();
	return signers.map((signer) => {
		const keyId = canonicalKeyId(signer.keyId);
		if (!isAddress(signer.address, { strict: true }) || isAddressEqual(signer.address, zeroAddress)) throw new Error('Oracle signer address is invalid.');
		const address = getAddress(signer.address);
		if (keyIds.has(keyId) || addresses.has(address.toLowerCase())) throw new Error('Oracle signer set contains a duplicate identity.');
		keyIds.add(keyId);
		addresses.add(address.toLowerCase());
		return { keyId, address };
	});
}

/**
 * Bind a report to one exact, order-independent signer configuration.
 * Both key IDs and addresses are committed so operational key labels cannot be
 * silently rebound to different addresses (or vice versa).
 */
export function deriveMarketReportV1SignerSetId(signers: readonly MarketOracleSigner[]) {
	const canonicalSigners = validateSignerSet(signers).sort((left, right) => {
		if (left.keyId < right.keyId) return -1;
		if (left.keyId > right.keyId) return 1;
		return left.address.toLowerCase() < right.address.toLowerCase() ? -1 : 1;
	});
	return keccak256(encodeAbiParameters(
		[
			{ name: 'version', type: 'string' },
			{ name: 'quorum', type: 'uint8' },
			{ name: 'keyIds', type: 'string[]' },
			{ name: 'addresses', type: 'address[]' },
		],
		[
			MARKET_REPORT_V1_POLICY.signerSetVersion,
			MARKET_REPORT_V1_POLICY.quorum,
			canonicalSigners.map((signer) => signer.keyId),
			canonicalSigners.map((signer) => signer.address),
		],
	));
}

async function recoverAuthorizedMarketReportV1Signer(
	typedData: ReturnType<typeof marketReportV1TypedData>,
	attestation: MarketReportV1Attestation,
	signers: readonly MarketOracleSigner[],
) {
	const keyId = canonicalKeyId(attestation.keyId);
	const expected = signers.find((signer) => signer.keyId === keyId);
	if (!expected) throw new Error('Oracle report contains an unauthorized signer key ID.');
	if (!/^0x[0-9a-fA-F]{130}$/.test(attestation.signature)) throw new Error('Oracle signature must be exactly 65 bytes.');
	const recovered = getAddress(await recoverTypedDataAddress({ ...typedData, signature: attestation.signature }));
	if (!isAddressEqual(recovered, expected.address)) throw new Error('Oracle signature does not match its authorized signer.');
	return expected;
}

/**
 * Verify one signer response without requiring quorum. Coordinators can use
 * this to discard a bad/offline signer response before applying the fail-closed
 * 2-of-3 quorum check to the remaining attestations.
 */
export async function verifyMarketReportV1Attestation(
	context: MarketReportV1Context,
	report: MarketReportV1Message,
	attestation: MarketReportV1Attestation,
	allowedSigners: readonly MarketOracleSigner[],
) {
	const signers = validateSignerSet(allowedSigners);
	const expectedSignerSetId = deriveMarketReportV1SignerSetId(signers);
	if (bytes32(report.signerSetId, 'signerSetId') !== expectedSignerSetId.toLowerCase()) {
		throw new Error('Oracle report signer set ID does not match the authorized signer set.');
	}
	return recoverAuthorizedMarketReportV1Signer(
		marketReportV1TypedData(context, report),
		attestation,
		signers,
	);
}

export async function verifyMarketReportV1Quorum(
	context: MarketReportV1Context,
	report: MarketReportV1Message,
	attestations: readonly MarketReportV1Attestation[],
	allowedSigners: readonly MarketOracleSigner[],
) {
	const signers = validateSignerSet(allowedSigners);
	const expectedSignerSetId = deriveMarketReportV1SignerSetId(signers);
	if (bytes32(report.signerSetId, 'signerSetId') !== expectedSignerSetId.toLowerCase()) {
		throw new Error('Oracle report signer set ID does not match the authorized signer set.');
	}
	if (attestations.length < MARKET_REPORT_V1_POLICY.quorum) throw new Error('Oracle report has insufficient signatures for quorum.');
	if (attestations.length > signers.length) throw new Error('Oracle report contains too many signatures.');
	const byKeyId = new Map(signers.map((signer) => [signer.keyId, signer] as const));
	const usedKeyIds = new Set<string>();
	const recoveredAddresses = new Set<string>();
	const validSigners: MarketOracleSigner[] = [];
	const typedData = marketReportV1TypedData(context, report);

	for (const attestation of attestations) {
		const keyId = canonicalKeyId(attestation.keyId);
		if (usedKeyIds.has(keyId)) throw new Error('Oracle report contains a duplicate signer key ID.');
		usedKeyIds.add(keyId);
		const expected = byKeyId.get(keyId);
		if (!expected) throw new Error('Oracle report contains an unauthorized signer key ID.');
		const recovered = await recoverAuthorizedMarketReportV1Signer(typedData, attestation, signers);
		if (recoveredAddresses.has(recovered.address.toLowerCase())) throw new Error('Oracle report contains a duplicate recovered signer.');
		recoveredAddresses.add(recovered.address.toLowerCase());
		validSigners.push(expected);
	}

	if (validSigners.length < MARKET_REPORT_V1_POLICY.quorum) throw new Error('Oracle report has insufficient valid signatures for quorum.');
	validSigners.sort((left, right) => left.address.toLowerCase().localeCompare(right.address.toLowerCase()));
	return { reportId: hashMarketReportV1(context, report), signers: validSigners };
}

export async function acceptMarketReportV1ForPrice(
	context: MarketReportV1Context,
	report: MarketReportV1Message,
	attestations: readonly MarketReportV1Attestation[],
	allowedSigners: readonly MarketOracleSigner[],
	consumer: MarketReportConsumerState,
) {
	uint64(consumer.nowSeconds, 'nowSeconds');
	if (consumer.lastAcceptedRoundId !== null) uint64(consumer.lastAcceptedRoundId, 'lastAcceptedRoundId');
	validateMarketReportV1(report);
	if (report.status !== 1) throw new Error('A suspended Oracle report cannot supply a consumer price.');
	const futureLimit = consumer.nowSeconds + BigInt(MARKET_REPORT_V1_POLICY.maxFutureSkewSeconds);
	if (report.observedAt > futureLimit || report.issuedAt > futureLimit) throw new Error('Oracle report is too far in the future.');
	if (consumer.nowSeconds > report.observedAt + BigInt(MARKET_REPORT_V1_POLICY.maxObservationAgeSeconds)) {
		throw new Error('Oracle report observation is stale.');
	}
	if (consumer.nowSeconds >= report.expiresAt) throw new Error('Oracle report is expired.');
	if (consumer.lastAcceptedRoundId !== null && report.roundId <= consumer.lastAcceptedRoundId) throw new Error('Oracle report is replayed or out of order.');
	const quorum = await verifyMarketReportV1Quorum(context, report, attestations, allowedSigners);
	return { ...quorum, price: report.price, decimals: report.decimals, roundId: report.roundId };
}
