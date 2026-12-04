import type { PrivateKeyAccount } from 'viem/accounts';
import type {
	MarketQualityReplayHeadScopeHeaderSourceV1,
	MarketQualityReplayHeadScopeV1,
} from '../../scripts/publish-market-quality-replay-head-v1';
import type { MarketQualityReplayCheckpointV1Signer } from './market-quality-replay-checkpoint-v1';
import type { MarketQualityReplayHeadReceiptV1Envelope } from './market-quality-replay-head-receipt-v1';

/** Backend-neutral failures exposed by a replay-head service implementation. */
export type MarketQualityReplayHeadServiceV1ErrorCode =
	| 'unknown-scope'
	| 'idempotency-conflict'
	| 'invalid-request'
	| 'cas-rejected'
	| 'storage-corruption'
	| 'storage-unavailable';

export class MarketQualityReplayHeadServiceV1Error extends Error {
	readonly code: MarketQualityReplayHeadServiceV1ErrorCode;

	constructor(code: MarketQualityReplayHeadServiceV1ErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'MarketQualityReplayHeadServiceV1Error';
		this.code = code;
	}
}

/**
 * Public identities and the local witness account required by the common
 * replay-head state machine. Persistence-specific options belong to the
 * concrete backend rather than this configuration.
 */
export interface MarketQualityReplayHeadServiceV1ScopeConfiguration
	extends MarketQualityReplayHeadScopeV1 {
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witnessKeyId: string;
	witnessAccount: PrivateKeyAccount;
}

/** Result fields consumed independently of the persistence backend. */
export interface MarketQualityReplayHeadServiceV1CasResult {
	idempotent: boolean;
	receipt: MarketQualityReplayHeadReceiptV1Envelope;
}

/** HTTP-facing replay-head operations implemented by any durable backend. */
export interface MarketQualityReplayHeadServiceV1 {
	getCurrentHead(
		scope: MarketQualityReplayHeadScopeV1,
	): Promise<MarketQualityReplayHeadReceiptV1Envelope | null>;

	compareAndSet(
		input: string | Uint8Array,
		scopeHeaders: MarketQualityReplayHeadScopeHeaderSourceV1,
	): Promise<MarketQualityReplayHeadServiceV1CasResult>;
}
