import { getAddress, isAddress, isAddressEqual, type Address, type Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { MARKET_REPORT_V1_POLICY } from '../../../shared/src/config/market';
import { canonicalizeMarketEvidenceV1 } from '../market/market-evidence-v1';
import {
	deriveMarketReportV1SignerSetId,
	hashMarketReportV1,
	marketDecimalToUnits,
	marketReportV1TypedData,
	validateMarketReportV1,
	type MarketOracleSigner,
	type MarketReportV1Context,
} from '../market/market-report-v1';
import type { OracleSignerSignRequest, OracleSignerSignResponse } from './oracle-signer-wire';
import { OracleSignerEquivocationError, type OracleSignerCommitStore } from './oracle-signer-store';

export class OracleSignerValidationError extends Error {
	readonly code = 'ORACLE_SIGNER_REQUEST_REJECTED';

	constructor(message: string) {
		super(message);
		this.name = 'OracleSignerValidationError';
	}
}

export class OracleSignerUnavailableError extends Error {
	readonly code = 'ORACLE_SIGNER_UNAVAILABLE';

	constructor(cause?: unknown) {
		super('Oracle signer durable state storage is unavailable.', { cause });
		this.name = 'OracleSignerUnavailableError';
	}
}

export interface OracleSignerRuntimeOptions {
	context: MarketReportV1Context;
	allowedSigners: readonly MarketOracleSigner[];
	keyId: string;
	expectedAddress: Address;
	account: PrivateKeyAccount;
	commitStore: OracleSignerCommitStore;
	nowSeconds?: () => bigint;
}

function sameHex(left: Hex, right: Hex) {
	return left.toLowerCase() === right.toLowerCase();
}

/**
 * A single-key signer. It validates the complete policy envelope and canonical
 * evidence before touching its private key, then durably commits the report
 * digest before returning an EIP-712 signature.
 */
export class OracleSignerRuntime {
	private readonly context: MarketReportV1Context;
	private readonly keyId: string;
	private readonly address: Address;
	private readonly account: PrivateKeyAccount;
	private readonly commitStore: OracleSignerCommitStore;
	private readonly nowSeconds: () => bigint;
	private readonly signerSetId: Hex;
	private readiness: 'initializing' | 'ready' | 'unavailable' = 'initializing';
	private readinessFailure: unknown;
	private readinessProbe: Promise<void> | undefined;

	constructor(options: OracleSignerRuntimeOptions) {
		this.signerSetId = deriveMarketReportV1SignerSetId(options.allowedSigners);
		const expectedAddress = getAddress(options.expectedAddress);
		const configuredSigner = options.allowedSigners.find((signer) => signer.keyId === options.keyId);
		if (!configuredSigner || !isAddressEqual(configuredSigner.address, expectedAddress)) {
			throw new Error('Oracle signer identity is not present in the configured signer set.');
		}
		if (!isAddress(options.account.address, { strict: true }) || !isAddressEqual(options.account.address, expectedAddress)) {
			throw new Error('Oracle signer private key does not match the configured address.');
		}
		this.context = { chainId: options.context.chainId, verifyingContract: getAddress(options.context.verifyingContract) };
		this.keyId = options.keyId;
		this.address = expectedAddress;
		this.account = options.account;
		this.commitStore = options.commitStore;
		this.nowSeconds = options.nowSeconds ?? (() => BigInt(Math.floor(Date.now() / 1_000)));
	}

	health() {
		return {
			status: this.readiness,
			keyId: this.keyId,
			address: this.address,
			signerSetId: this.signerSetId,
		};
	}

	/**
	 * Readiness is earned once per process by proving the commit store supports
	 * the durability primitives needed to prevent equivocation. A failed probe
	 * is sticky until restart; readiness never flaps through automatic retries.
	 */
	async initialize() {
		if (this.readiness === 'ready') return;
		if (this.readiness === 'unavailable') throw new OracleSignerUnavailableError(this.readinessFailure);
		this.readinessProbe ??= Promise.resolve()
			.then(() => this.commitStore.assertReady())
			.then(() => { this.readiness = 'ready'; })
			.catch((error: unknown) => {
				this.readinessFailure = error;
				this.readiness = 'unavailable';
			});
		await this.readinessProbe;
		if (!this.isReady()) throw new OracleSignerUnavailableError(this.readinessFailure);
	}

	async sign(request: OracleSignerSignRequest): Promise<OracleSignerSignResponse> {
		await this.initialize();
		this.validateRequest(request);
		const reportId = hashMarketReportV1(this.context, request.report);
		try {
			await this.commitStore.assertConsistent(request.report.roundId, reportId);
		} catch (error) {
			if (error instanceof OracleSignerEquivocationError) throw error;
			this.readinessFailure = error;
			this.readiness = 'unavailable';
			throw new OracleSignerUnavailableError(error);
		}
		const signature = await this.account.signTypedData(marketReportV1TypedData(this.context, request.report));
		return { keyId: this.keyId, address: this.address, reportId, signature };
	}

	private validateRequest(request: OracleSignerSignRequest) {
		try {
			this.validateContext(request.context);
			validateMarketReportV1(request.report);
			if (!sameHex(request.report.signerSetId, this.signerSetId)) {
				throw new Error('Oracle report signer set does not match this signer.');
			}
			this.validateTiming(request.report.observedAt, request.report.issuedAt, request.report.expiresAt);
			const evidence = canonicalizeMarketEvidenceV1(request.evidence);
			if (!sameHex(evidence.evidenceHash, request.report.evidenceHash)) {
				throw new Error('Oracle report evidence hash does not match canonical evidence.');
			}
			if (evidence.acceptedSourceCount !== request.report.acceptedSourceCount) {
				throw new Error('Oracle report accepted-source count does not match canonical evidence.');
			}
			if (evidence.reportObservedAtSeconds !== request.report.observedAt) {
				throw new Error('Oracle report observation time does not match canonical evidence.');
			}
			const expectsAvailable = evidence.evidence.strict.status === 'available';
			if ((request.report.status === 1) !== expectsAvailable) {
				throw new Error('Oracle report status does not match canonical evidence.');
			}
			const evidencePrice = evidence.evidence.strict.tbcUsd;
			const expectedPrice = evidencePrice === null ? 0n : marketDecimalToUnits(evidencePrice);
			if (request.report.price !== expectedPrice) {
				throw new Error('Oracle report price does not match canonical evidence.');
			}
		} catch (error) {
			if (error instanceof OracleSignerValidationError) throw error;
			throw new OracleSignerValidationError(error instanceof Error ? error.message : 'Oracle signer rejected the request.');
		}
	}

	private isReady() {
		return this.readiness === 'ready';
	}

	private validateContext(context: MarketReportV1Context) {
		if (context.chainId !== this.context.chainId
			|| !isAddress(context.verifyingContract, { strict: true })
			|| !isAddressEqual(context.verifyingContract, this.context.verifyingContract)) {
			throw new Error('Oracle report EIP-712 domain does not match this signer.');
		}
	}

	private validateTiming(observedAt: bigint, issuedAt: bigint, expiresAt: bigint) {
		const now = this.nowSeconds();
		if (now < 0n) throw new Error('Oracle signer clock is invalid.');
		const futureLimit = now + BigInt(MARKET_REPORT_V1_POLICY.maxFutureSkewSeconds);
		if (observedAt > futureLimit || issuedAt > futureLimit) throw new Error('Oracle report is too far in the future.');
		if (now > observedAt + BigInt(MARKET_REPORT_V1_POLICY.maxObservationAgeSeconds)) {
			throw new Error('Oracle report observation is stale.');
		}
		if (now >= expiresAt) throw new Error('Oracle report is expired.');
	}
}
