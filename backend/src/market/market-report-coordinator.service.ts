import { MARKET_REPORT_V1_POLICY } from '../../../shared/src/config/market';
import {
	buildMarketReportV1,
	hashMarketReportV1,
	verifyMarketReportV1Attestation,
	verifyMarketReportV1Quorum,
	type MarketOracleSigner,
	type MarketReportV1Attestation,
	type MarketReportV1Context,
	type MarketReportV1Input,
	type MarketReportV1Message,
} from './market-report-v1';
import {
	parseMarketSignerAttestation,
	type MarketSignerClient,
} from './market-signer.client';

const DEFAULT_REQUEST_TIMEOUT_MS = 2_500;
const DEFAULT_CACHED_ROUNDS = 4;

export const MARKET_REPORT_COORDINATOR_STATUSES = [
	'not-configured',
	'collecting',
	'verified',
	'failed',
	'suspended',
	'expired',
] as const;

export const MARKET_REPORT_SIGNER_STATES = [
	'not-requested',
	'pending',
	'verified',
	'timeout',
	'unavailable',
	'invalid',
	'not-required',
] as const;

export type MarketReportCoordinatorStatus = typeof MARKET_REPORT_COORDINATOR_STATUSES[number];
export type MarketReportSignerState = typeof MARKET_REPORT_SIGNER_STATES[number];
export type MarketReportCoordinatorFailure =
	| 'candidate-invalid'
	| 'quorum-not-reached'
	| 'report-expired'
	| null;

export interface MarketReportCandidate<Evidence = unknown> {
	input: MarketReportV1Input;
	evidence: Evidence;
}

export interface ConfiguredMarketReportSigner<Evidence = unknown> {
	identity: MarketOracleSigner;
	client: MarketSignerClient<Evidence>;
}

export interface MarketReportCoordinatorConfig<Evidence = unknown> {
	context: MarketReportV1Context;
	signers: readonly ConfiguredMarketReportSigner<Evidence>[];
	requestTimeoutMs?: number;
	maxCachedRounds?: number;
	nowSeconds?: () => bigint;
}

export interface PublicMarketReportCoordinatorStatus {
	version: 'market-report-coordinator-v1';
	configured: boolean;
	status: MarketReportCoordinatorStatus;
	roundId: string | null;
	reportId: string | null;
	issuedAtSeconds: string | null;
	expiresAtSeconds: string | null;
	sourceStatus: 'available' | 'suspended' | null;
	quorum: {
		required: number;
		valid: number;
	};
	failure: MarketReportCoordinatorFailure;
	signers: readonly {
		keyId: string;
		state: MarketReportSignerState;
	}[];
}

/**
 * Internal result for a backend publisher. `publicStatus` is the only portion
 * intended for an unauthenticated status endpoint; attestations are kept out
 * of that DTO deliberately.
 */
export interface MarketReportCoordinationResult {
	publicStatus: PublicMarketReportCoordinatorStatus;
	report: Readonly<MarketReportV1Message> | null;
	attestations: readonly MarketReportV1Attestation[];
}

interface CoordinatorRound<Evidence> {
	roundId: bigint;
	report: Readonly<MarketReportV1Message> | null;
	reportId: string | null;
	evidence: Readonly<Evidence> | null;
	baseStatus: 'collecting' | 'verified' | 'failed';
	failure: MarketReportCoordinatorFailure;
	signerStates: Map<string, MarketReportSignerState>;
	attestations: MarketReportV1Attestation[];
	controllers: Map<string, AbortController>;
	finalizing: boolean;
	settled: boolean;
	completion: Promise<void>;
	resolveCompletion: () => void;
}

interface SignerOutcome {
	keyId: string;
	state: Exclude<MarketReportSignerState, 'not-requested' | 'pending' | 'not-required'>;
	attestation: MarketReportV1Attestation | null;
}

function deepFreeze<T>(value: T): Readonly<T> {
	if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
	for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
	return Object.freeze(value);
}

function cloneAndFreeze<T>(value: T): Readonly<T> {
	return deepFreeze(structuredClone(value));
}

function createCompletion() {
	let resolve: () => void = () => undefined;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function signerIdentity(entry: ConfiguredMarketReportSigner<unknown>) {
	return { keyId: entry.identity.keyId, address: entry.identity.address };
}

function timeoutMilliseconds(value: number | undefined) {
	const timeout = value ?? DEFAULT_REQUEST_TIMEOUT_MS;
	if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30_000) {
		throw new Error('Oracle signer request timeout must be between 1 and 30000 milliseconds.');
	}
	return timeout;
}

function cachedRoundCount(value: number | undefined) {
	const count = value ?? DEFAULT_CACHED_ROUNDS;
	if (!Number.isSafeInteger(count) || count < 1 || count > 60) {
		throw new Error('Oracle signer round cache size must be between 1 and 60.');
	}
	return count;
}

export class MarketReportCoordinatorService<Evidence = unknown> {
	readonly #config: MarketReportCoordinatorConfig<Evidence> | null;
	readonly #allowedSigners: readonly MarketOracleSigner[];
	readonly #requestTimeoutMs: number;
	readonly #maxCachedRounds: number;
	readonly #nowSeconds: () => bigint;
	readonly #rounds = new Map<bigint, CoordinatorRound<Evidence>>();
	#latestRoundId: bigint | null = null;

	constructor(config: MarketReportCoordinatorConfig<Evidence> | null) {
		this.#config = config;
		this.#requestTimeoutMs = timeoutMilliseconds(config?.requestTimeoutMs);
		this.#maxCachedRounds = cachedRoundCount(config?.maxCachedRounds);
		this.#nowSeconds = config?.nowSeconds ?? (() => BigInt(Math.floor(Date.now() / 1_000)));
		if (!config) {
			this.#allowedSigners = [];
			return;
		}
		if (config.signers.length !== MARKET_REPORT_V1_POLICY.signerCount) {
			throw new Error('Oracle coordinator requires exactly three configured signers.');
		}
		if (new Set(config.signers.map((entry) => entry.client)).size !== config.signers.length) {
			throw new Error('Oracle coordinator signer adapters must be distinct instances.');
		}
		this.#allowedSigners = config.signers.map((entry) => signerIdentity(entry));
		// buildMarketReportV1 performs the canonical signer-set validation. Use a
		// minimal valid input so bad or duplicate identities fail at startup.
		const validationReport = buildMarketReportV1({
			status: 'available',
			price: '1',
			roundId: 1n,
			observedAt: BigInt(MARKET_REPORT_V1_POLICY.cadenceSeconds),
			issuedAt: BigInt(MARKET_REPORT_V1_POLICY.cadenceSeconds),
			expiresAt: BigInt(MARKET_REPORT_V1_POLICY.cadenceSeconds + 1),
			acceptedSourceCount: MARKET_REPORT_V1_POLICY.requiredSourceCount,
			evidenceHash: `0x${'01'.repeat(32)}`,
		}, this.#allowedSigners);
		hashMarketReportV1(config.context, validationReport);
	}

	coordinate(candidate: MarketReportCandidate<Evidence>): Promise<MarketReportCoordinationResult> {
		if (!this.#config) return Promise.resolve(this.#notConfiguredResult());
		const existing = this.#rounds.get(candidate.input.roundId);
		if (existing) return existing.completion.then(() => this.#materialize(existing));

		const completion = createCompletion();
		const round: CoordinatorRound<Evidence> = {
			roundId: candidate.input.roundId,
			report: null,
			reportId: null,
			evidence: null,
			baseStatus: 'collecting',
			failure: null,
			signerStates: new Map(this.#config.signers.map((entry) => [entry.identity.keyId, 'not-requested'] as const)),
			attestations: [],
			controllers: new Map(),
			finalizing: false,
			settled: false,
			completion: completion.promise,
			resolveCompletion: completion.resolve,
		};
		this.#rounds.set(round.roundId, round);
		if (this.#latestRoundId === null || round.roundId > this.#latestRoundId) this.#latestRoundId = round.roundId;
		this.#pruneCache();

		try {
			const input = cloneAndFreeze(candidate.input);
			round.evidence = cloneAndFreeze(candidate.evidence);
			round.report = deepFreeze(buildMarketReportV1(input, this.#allowedSigners));
			round.reportId = hashMarketReportV1(this.#config.context, round.report);
			const now = this.#nowSeconds();
			const futureLimit = now + BigInt(MARKET_REPORT_V1_POLICY.maxFutureSkewSeconds);
			if (round.report.observedAt > futureLimit || round.report.issuedAt > futureLimit) {
				throw new Error('Oracle candidate is too far in the future.');
			}
			if (now > round.report.observedAt + BigInt(MARKET_REPORT_V1_POLICY.maxObservationAgeSeconds)) {
				throw new Error('Oracle candidate observation is stale.');
			}
			if (now >= round.report.expiresAt) {
				round.baseStatus = 'failed';
				round.failure = 'report-expired';
				this.#settle(round);
				return round.completion.then(() => this.#materialize(round));
			}
		} catch {
			round.baseStatus = 'failed';
			round.failure = round.failure ?? 'candidate-invalid';
			this.#settle(round);
			return round.completion.then(() => this.#materialize(round));
		}

		for (const entry of this.#config.signers) {
			round.signerStates.set(entry.identity.keyId, 'pending');
			const controller = new AbortController();
			round.controllers.set(entry.identity.keyId, controller);
			void this.#collectSigner(round, entry, controller).then((outcome) => this.#acceptOutcome(round, outcome));
		}
		return round.completion.then(() => this.#materialize(round));
	}

	getPublicStatus(): PublicMarketReportCoordinatorStatus {
		if (this.#latestRoundId === null) return this.#configuredIdleStatus();
		const round = this.#rounds.get(this.#latestRoundId);
		return round ? this.#publicStatus(round) : this.#configuredIdleStatus();
	}

	async #collectSigner(
		round: CoordinatorRound<Evidence>,
		entry: ConfiguredMarketReportSigner<Evidence>,
		controller: AbortController,
	): Promise<SignerOutcome> {
		const keyId = entry.identity.keyId;
		let timer: NodeJS.Timeout | undefined;
		let timedOut = false;
		const timeout = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => {
				timedOut = true;
				controller.abort();
				reject(new Error('signer-timeout'));
			}, this.#requestTimeoutMs);
		});

		let response: unknown;
		try {
			response = await Promise.race([
				entry.client.requestAttestation({
					context: this.#config!.context,
					report: round.report!,
					evidence: round.evidence as Evidence,
				}, { signal: controller.signal }),
				timeout,
			]);
		} catch {
			return {
				keyId,
				state: timedOut ? 'timeout' : 'unavailable',
				attestation: null,
			};
		} finally {
			if (timer) clearTimeout(timer);
		}

		try {
			const attestation = parseMarketSignerAttestation(response, keyId);
			await verifyMarketReportV1Attestation(
				this.#config!.context,
				round.report!,
				attestation,
				this.#allowedSigners,
			);
			return { keyId, state: 'verified', attestation };
		} catch {
			return { keyId, state: 'invalid', attestation: null };
		}
	}

	#acceptOutcome(round: CoordinatorRound<Evidence>, outcome: SignerOutcome) {
		if (round.settled) return;
		round.signerStates.set(outcome.keyId, outcome.state);
		if (outcome.attestation) round.attestations.push(outcome.attestation);

		const pending = [...round.signerStates.values()].filter((state) => state === 'pending').length;
		if (round.attestations.length >= MARKET_REPORT_V1_POLICY.quorum && !round.finalizing) {
			round.finalizing = true;
			const quorum = Object.freeze(round.attestations.slice(0, MARKET_REPORT_V1_POLICY.quorum));
			void verifyMarketReportV1Quorum(
				this.#config!.context,
				round.report!,
				quorum,
				this.#allowedSigners,
			).then(() => {
				if (round.settled) return;
				round.attestations = [...quorum];
				round.baseStatus = 'verified';
				round.failure = null;
				this.#settle(round);
			}).catch(() => {
				if (round.settled) return;
				round.baseStatus = 'failed';
				round.failure = 'quorum-not-reached';
				this.#settle(round);
			});
			return;
		}
		if (!round.finalizing
			&& (round.attestations.length + pending < MARKET_REPORT_V1_POLICY.quorum || pending === 0)) {
			round.baseStatus = 'failed';
			round.failure = 'quorum-not-reached';
			this.#settle(round);
		}
	}

	#settle(round: CoordinatorRound<Evidence>) {
		if (round.settled) return;
		round.settled = true;
		for (const [keyId, controller] of round.controllers) {
			if (round.signerStates.get(keyId) !== 'pending') continue;
			round.signerStates.set(keyId, 'not-required');
			controller.abort();
		}
		round.resolveCompletion();
	}

	#materialize(round: CoordinatorRound<Evidence>): MarketReportCoordinationResult {
		return {
			publicStatus: this.#publicStatus(round),
			report: round.report,
			attestations: Object.freeze([...round.attestations]),
		};
	}

	#publicStatus(round: CoordinatorRound<Evidence>): PublicMarketReportCoordinatorStatus {
		// Expiry is a lifecycle transition for a report that previously reached
		// quorum. A built-but-unsigned candidate may also have an expiresAt, but
		// crossing it must not erase the original candidate/quorum failure.
		const expired = round.baseStatus === 'verified'
			&& round.report !== null
			&& this.#nowSeconds() >= round.report.expiresAt;
		const status: MarketReportCoordinatorStatus = expired
			? 'expired'
			: round.baseStatus === 'verified'
				? round.report?.status === 2 ? 'suspended' : 'verified'
				: round.baseStatus;
		return {
			version: 'market-report-coordinator-v1',
			configured: true,
			status,
			roundId: round.roundId.toString(10),
			reportId: round.reportId,
			issuedAtSeconds: round.report?.issuedAt.toString(10) ?? null,
			expiresAtSeconds: round.report?.expiresAt.toString(10) ?? null,
			sourceStatus: round.report ? round.report.status === 1 ? 'available' : 'suspended' : null,
			quorum: {
				required: MARKET_REPORT_V1_POLICY.quorum,
				valid: round.attestations.length,
			},
			failure: expired ? 'report-expired' : round.failure,
			signers: this.#config!.signers.map((entry) => ({
				keyId: entry.identity.keyId,
				state: round.signerStates.get(entry.identity.keyId) ?? 'not-requested',
			})),
		};
	}

	#notConfiguredResult(): MarketReportCoordinationResult {
		return {
			publicStatus: {
				version: 'market-report-coordinator-v1',
				configured: false,
				status: 'not-configured',
				roundId: null,
				reportId: null,
				issuedAtSeconds: null,
				expiresAtSeconds: null,
				sourceStatus: null,
				quorum: { required: MARKET_REPORT_V1_POLICY.quorum, valid: 0 },
				failure: null,
				signers: [],
			},
			report: null,
			attestations: [],
		};
	}

	#configuredIdleStatus(): PublicMarketReportCoordinatorStatus {
		if (!this.#config) return this.#notConfiguredResult().publicStatus;
		return {
			...this.#notConfiguredResult().publicStatus,
			configured: true,
			signers: this.#config.signers.map((entry) => ({
				keyId: entry.identity.keyId,
				state: 'not-requested',
			})),
		};
	}

	#pruneCache() {
		if (this.#rounds.size <= this.#maxCachedRounds) return;
		const removable = [...this.#rounds.keys()]
			.filter((roundId) => roundId !== this.#latestRoundId && this.#rounds.get(roundId)?.settled)
			.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
		while (this.#rounds.size > this.#maxCachedRounds && removable.length > 0) {
			this.#rounds.delete(removable.shift()!);
		}
	}
}
