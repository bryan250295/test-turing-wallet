import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { formatUnits } from 'viem';
import { MARKET_REPORT_V1_POLICY } from '../../../shared/src/config/market';
import { environment } from '../config/environment';
import { buildMarketEvidenceV1, type MarketEvidenceV1 } from './market-evidence-v1';
import {
	MarketReportCoordinatorService,
	type MarketReportCoordinationResult,
	type PublicMarketReportCoordinatorStatus,
} from './market-report-coordinator.service';
import { HttpMarketSignerClient } from './market-signer.client';
import { MarketService, type TbcMarketSnapshot } from './market.service';

export interface PublicMarketOracleRuntimeStatus {
	version: 'market-oracle-runtime-v1';
	updatedAt: string;
	coordination: PublicMarketReportCoordinatorStatus;
	report: {
		pair: typeof MARKET_REPORT_V1_POLICY.pair;
		reportId: string;
		roundId: string;
		price: string | null;
		decimals: number;
		status: 'available' | 'suspended';
		observedAt: string;
		issuedAt: string;
		expiresAt: string;
		evidenceHash: string;
	} | null;
	consumer: {
		status: 'not-configured';
		message: string;
	};
	trustBoundary: {
		cryptographicQuorum: boolean;
		operationalIndependence: false;
		message: string;
	};
}

function isoSeconds(value: bigint) {
	const milliseconds = Number(value) * 1_000;
	if (!Number.isSafeInteger(milliseconds)) throw new Error('Oracle report timestamp is outside the JavaScript date range.');
	return new Date(milliseconds).toISOString();
}

function reportSummary(
	result: MarketReportCoordinationResult,
): PublicMarketOracleRuntimeStatus['report'] {
	const report = result.report;
	const reportId = result.publicStatus.reportId;
	const signedStatus = result.publicStatus.status === 'verified'
		|| result.publicStatus.status === 'suspended'
		|| result.publicStatus.status === 'expired';
	if (!signedStatus
		|| result.attestations.length < MARKET_REPORT_V1_POLICY.quorum
		|| !report
		|| !reportId) return null;
	return {
		pair: MARKET_REPORT_V1_POLICY.pair,
		reportId,
		roundId: report.roundId.toString(10),
		price: report.status === 1 ? formatUnits(report.price, report.decimals) : null,
		decimals: report.decimals,
		status: report.status === 1 ? 'available' : 'suspended',
		observedAt: isoSeconds(report.observedAt),
		issuedAt: isoSeconds(report.issuedAt),
		expiresAt: isoSeconds(report.expiresAt),
		evidenceHash: report.evidenceHash,
	};
}

function publicStatus(
	coordination: PublicMarketReportCoordinatorStatus,
	report: PublicMarketOracleRuntimeStatus['report'],
): PublicMarketOracleRuntimeStatus {
	const cryptographicQuorum = coordination.status === 'verified' || coordination.status === 'suspended';
	return {
		version: 'market-oracle-runtime-v1',
		updatedAt: new Date().toISOString(),
		coordination,
		report,
		consumer: {
			status: 'not-configured',
			message: 'No deployed on-chain verifier or TuringUSD consumer is configured. This report must not drive borrowing or liquidation.',
		},
		trustBoundary: {
			cryptographicQuorum,
			operationalIndependence: false,
			message: coordination.configured
				? 'Three isolated signer endpoints validate and sign the same coordinator-supplied evidence; they do not independently collect exchange data. One host/operator provides process and key isolation, not data-origin or operational independence.'
				: 'Signer endpoints are not configured. The live market estimate remains unsigned, with no independent signer data collection.',
		},
	};
}

@Injectable()
export class MarketOracleRuntimeService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(MarketOracleRuntimeService.name);
	private readonly coordinator: MarketReportCoordinatorService<MarketEvidenceV1>;
	private readonly configured: boolean;
	private readonly subscribers = new Set<(status: PublicMarketOracleRuntimeStatus) => void>();
	private readonly attemptedRounds = new Set<bigint>();
	private unsubscribeMarket: (() => void) | undefined;
	private latestReport: PublicMarketOracleRuntimeStatus['report'] = null;
	private latestStartedRoundId: bigint | null = null;

	constructor(private readonly market: MarketService) {
		const config = environment().oracleReport;
		this.configured = config.enabled;
		this.coordinator = new MarketReportCoordinatorService(config.enabled ? {
			context: { chainId: config.chainId, verifyingContract: config.verifyingContract },
			requestTimeoutMs: config.signerTimeoutMs,
			signers: config.signers.map((signer) => ({
				identity: { keyId: signer.keyId, address: signer.address },
				client: new HttpMarketSignerClient<MarketEvidenceV1>(new URL('sign', signer.url).toString()),
			})),
		} : null);
	}

	onModuleInit() {
		if (!this.configured) return;
		this.unsubscribeMarket = this.market.subscribe((snapshot) => {
			void this.coordinate(snapshot).catch(() => {
				this.logger.warn('Oracle report coordination rejected the current market snapshot.');
			});
		});
	}

	onModuleDestroy() {
		this.unsubscribeMarket?.();
		this.unsubscribeMarket = undefined;
		this.subscribers.clear();
	}

	getStatus() {
		const coordination = this.coordinator.getPublicStatus();
		return publicStatus(coordination, this.reportFor(coordination));
	}

	subscribe(listener: (status: PublicMarketOracleRuntimeStatus) => void) {
		this.subscribers.add(listener);
		listener(this.getStatus());
		return () => this.subscribers.delete(listener);
	}

	async refresh() {
		if (!this.configured) return this.getStatus();
		await this.coordinate(await this.market.getTbcUsd());
		return this.getStatus();
	}

	private async coordinate(snapshot: TbcMarketSnapshot) {
		const evidence = buildMarketEvidenceV1(snapshot);
		const nowSeconds = BigInt(Math.floor(Date.now() / 1_000));
		const issuedAt = evidence.reportObservedAtSeconds > nowSeconds
			? evidence.reportObservedAtSeconds
			: nowSeconds;
		const roundId = issuedAt / BigInt(MARKET_REPORT_V1_POLICY.cadenceSeconds);
		if (this.latestStartedRoundId !== null && roundId < this.latestStartedRoundId) return;
		if (this.attemptedRounds.has(roundId)) return;
		this.attemptedRounds.add(roundId);
		while (this.attemptedRounds.size > 4) this.attemptedRounds.delete(this.attemptedRounds.values().next().value!);
		this.latestStartedRoundId = roundId;
		this.latestReport = null;

		const pending = this.coordinator.coordinate({
			input: {
				status: evidence.evidence.strict.status,
				price: evidence.evidence.strict.tbcUsd,
				roundId,
				observedAt: evidence.reportObservedAtSeconds,
				issuedAt,
				expiresAt: issuedAt + BigInt(MARKET_REPORT_V1_POLICY.maxValiditySeconds),
				acceptedSourceCount: evidence.acceptedSourceCount,
				evidenceHash: evidence.evidenceHash,
			},
			evidence: evidence.evidence,
		});
		const collecting = this.coordinator.getPublicStatus();
		this.publish(publicStatus(collecting, this.reportFor(collecting)));
		const result = await pending;
		if (this.latestStartedRoundId !== roundId) return;
		this.latestReport = reportSummary(result);
		this.publish(publicStatus(result.publicStatus, this.reportFor(result.publicStatus)));
	}

	private reportFor(
		coordination: PublicMarketReportCoordinatorStatus,
	): PublicMarketOracleRuntimeStatus['report'] {
		if (!this.latestReport || this.latestReport.roundId !== coordination.roundId) return null;
		return coordination.status === 'verified'
			|| coordination.status === 'suspended'
			|| coordination.status === 'expired'
			? this.latestReport
			: null;
	}

	private publish(status: PublicMarketOracleRuntimeStatus) {
		for (const listener of this.subscribers) {
			try { listener(status); }
			catch { this.logger.warn('Oracle report status subscriber rejected an update.'); }
		}
	}
}
