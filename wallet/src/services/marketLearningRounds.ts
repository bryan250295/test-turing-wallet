import { backendData } from './backendClient';

export interface LearningRoundSummary {
	schemaVersion: 'learning-round-v1';
	roundId: string;
	pair: 'TBC/USD';
	bucketStart: string;
	generatedAt: string;
	recordedAt: string;
	formulaVersion: string;
	qualityPolicyVersion: string;
	strict: {
		status: 'available' | 'suspended';
		tbcUsd: string | null;
	};
	indicative: {
		tbcUsd: string | null;
		coverageWeight: number;
	};
	sourceCount: number;
	acceptedSourceCount: number;
	signerKeyId: null;
	signature: null;
}

export interface LearningRoundPage {
	rounds: LearningRoundSummary[];
	nextCursor: string | null;
}

interface LearningRoundQuery {
	limit?: number;
	before?: string;
	signal?: AbortSignal;
}

const MAX_PAGE_SIZE = 20;
const DEFAULT_PAGE_SIZE = 10;
const REQUEST_TIMEOUT_MS = 12_000;
const ROUND_ID_PATTERN = /^[1-9][0-9]*$/;
const POSITIVE_DECIMAL_PATTERN = /^(?:0|[1-9]\d{0,38})(?:\.\d{1,18})?$/;

function record(value: unknown, message: string) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
	return value as Record<string, unknown>;
}

function text(value: unknown, message: string, maxLength = 128) {
	if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new Error(message);
	return value;
}

function roundId(value: unknown, message = 'Invalid learning round ID.') {
	const parsed = text(value, message);
	if (!ROUND_ID_PATTERN.test(parsed)) throw new Error(message);
	return parsed;
}

function dateTime(value: unknown, message: string) {
	const parsed = text(value, message, 64);
	if (!Number.isFinite(Date.parse(parsed))) throw new Error(message);
	return parsed;
}

function count(value: unknown, message: string) {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 100) throw new Error(message);
	return value;
}

function positiveDecimal(value: unknown, message: string) {
	if (typeof value !== 'string' || !POSITIVE_DECIMAL_PATTERN.test(value) || !/[1-9]/.test(value)) throw new Error(message);
	return value;
}

function optionalPositiveDecimal(value: unknown, message: string) {
	return value === null ? null : positiveDecimal(value, message);
}

function normalizedDecimal(value: string) {
	const [integer, fraction = ''] = value.split('.');
	const normalizedFraction = fraction.replace(/0+$/, '');
	return normalizedFraction ? `${integer}.${normalizedFraction}` : integer;
}

function parseRound(value: unknown): LearningRoundSummary {
	const candidate = record(value, 'Invalid learning round.');
	if (candidate.schemaVersion !== 'learning-round-v1' || candidate.pair !== 'TBC/USD') {
		throw new Error('Unsupported learning round schema.');
	}
	const parsedRoundId = roundId(candidate.roundId);
	const bucketStart = dateTime(candidate.bucketStart, 'Invalid learning round bucket time.');
	const generatedAt = dateTime(candidate.generatedAt, 'Invalid learning round generation time.');
	const recordedAt = dateTime(candidate.recordedAt, 'Invalid learning round recording time.');
	const bucketStartMs = Date.parse(bucketStart);
	const generatedAtMs = Date.parse(generatedAt);
	if (bucketStartMs % 60_000 !== 0 || generatedAtMs < bucketStartMs || generatedAtMs >= bucketStartMs + 60_000) {
		throw new Error('Inconsistent learning round timestamps.');
	}

	const strict = record(candidate.strict, 'Invalid strict learning estimate.');
	if (strict.status !== 'available' && strict.status !== 'suspended') throw new Error('Invalid strict learning estimate status.');
	const strictTbcUsd = optionalPositiveDecimal(strict.tbcUsd, 'Invalid strict learning estimate price.');
	if (strict.status === 'available' ? strictTbcUsd === null : strictTbcUsd !== null) {
		throw new Error('Inconsistent strict learning estimate.');
	}

	const indicative = record(candidate.indicative, 'Invalid indicative learning estimate.');
	const indicativeTbcUsd = optionalPositiveDecimal(indicative.tbcUsd, 'Invalid indicative learning estimate price.');
	if (typeof indicative.coverageWeight !== 'number' || !Number.isFinite(indicative.coverageWeight)
		|| indicative.coverageWeight < 0 || indicative.coverageWeight > 1) {
		throw new Error('Invalid indicative learning estimate coverage.');
	}
	if (indicative.coverageWeight === 0 && indicativeTbcUsd !== null) {
		throw new Error('Inconsistent indicative learning estimate.');
	}

	const sourceCount = count(candidate.sourceCount, 'Invalid learning round source count.');
	const acceptedSourceCount = count(candidate.acceptedSourceCount, 'Invalid accepted source count.');
	if (sourceCount === 0 || acceptedSourceCount > sourceCount) throw new Error('Inconsistent learning round source counts.');
	if (strict.status === 'available') {
		if (acceptedSourceCount !== sourceCount || indicative.coverageWeight !== 1 || indicativeTbcUsd === null
			|| normalizedDecimal(strictTbcUsd!) !== normalizedDecimal(indicativeTbcUsd)) {
			throw new Error('Inconsistent available learning round.');
		}
	}
	if (candidate.signerKeyId !== null || candidate.signature !== null) {
		throw new Error('A learning round must remain unsigned.');
	}

	return {
		schemaVersion: 'learning-round-v1',
		roundId: parsedRoundId,
		pair: 'TBC/USD',
		bucketStart,
		generatedAt,
		recordedAt,
		formulaVersion: text(candidate.formulaVersion, 'Invalid learning round formula version.'),
		qualityPolicyVersion: text(candidate.qualityPolicyVersion, 'Invalid learning round quality policy version.'),
		strict: { status: strict.status, tbcUsd: strictTbcUsd },
		indicative: { tbcUsd: indicativeTbcUsd, coverageWeight: indicative.coverageWeight },
		sourceCount,
		acceptedSourceCount,
		signerKeyId: null,
		signature: null,
	};
}

export function parseLearningRoundPage(value: unknown): LearningRoundPage {
	const page = record(value, 'Invalid learning round history response.');
	if (!Array.isArray(page.rounds) || page.rounds.length > MAX_PAGE_SIZE) throw new Error('Invalid learning round history page.');
	const rounds = page.rounds.map(parseRound);
	const ids = new Set<string>();
	for (let index = 0; index < rounds.length; index += 1) {
		const current = rounds[index];
		if (ids.has(current.roundId)) throw new Error('Duplicate learning round ID.');
		ids.add(current.roundId);
		if (index > 0 && BigInt(rounds[index - 1].roundId) <= BigInt(current.roundId)) {
			throw new Error('Learning rounds are not ordered newest first.');
		}
	}
	const nextCursor = page.nextCursor === null ? null : roundId(page.nextCursor, 'Invalid learning round cursor.');
	if (nextCursor !== null && (rounds.length === 0 || nextCursor !== rounds.at(-1)?.roundId)) {
		throw new Error('Inconsistent learning round cursor.');
	}
	return { rounds, nextCursor };
}

function queryLimit(value: number | undefined) {
	const limit = value ?? DEFAULT_PAGE_SIZE;
	if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) throw new Error('Learning round history limit must be between 1 and 20.');
	return limit;
}

export async function fetchLearningRounds(query: LearningRoundQuery = {}): Promise<LearningRoundPage> {
	const params = new URLSearchParams({ limit: String(queryLimit(query.limit)) });
	if (query.before !== undefined) params.set('before', roundId(query.before, 'Invalid learning round cursor.'));
	const controller = new AbortController();
	let timedOut = false;
	const forwardAbort = () => controller.abort(query.signal?.reason);
	if (query.signal?.aborted) forwardAbort();
	else query.signal?.addEventListener('abort', forwardAbort, { once: true });
	const timeout = window.setTimeout(() => {
		timedOut = true;
		controller.abort(new DOMException('Learning round history request timed out.', 'TimeoutError'));
	}, REQUEST_TIMEOUT_MS);
	try {
		const value = await backendData(`/api/market/tbc-usd/rounds?${params.toString()}`, undefined, false, controller.signal);
		return parseLearningRoundPage(value);
	} catch (error) {
		if (timedOut) throw new Error('Learning round history request timed out. Try again.');
		throw error;
	} finally {
		window.clearTimeout(timeout);
		query.signal?.removeEventListener('abort', forwardAbort);
	}
}
