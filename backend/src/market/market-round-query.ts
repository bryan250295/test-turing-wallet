import { BadRequestException } from '@nestjs/common';
import { MARKET_LEARNING_ROUND_POLICY } from '../../../shared/src/config/market';

const POSTGRES_SIGNED_BIGINT_MAX = 9_223_372_036_854_775_807n;

export function parseMarketRoundLimit(raw: string | undefined) {
	if (raw === undefined || raw === '') return MARKET_LEARNING_ROUND_POLICY.defaultPageLimit;
	if (!/^[1-9][0-9]*$/.test(raw)) throw new BadRequestException('Round limit must be a positive integer.');
	const parsed = Number(raw);
	if (!Number.isSafeInteger(parsed) || parsed > MARKET_LEARNING_ROUND_POLICY.maxPageLimit) {
		throw new BadRequestException(`Round limit cannot exceed ${MARKET_LEARNING_ROUND_POLICY.maxPageLimit}.`);
	}
	return parsed;
}

export function parseMarketRoundId(raw: string | undefined, field = 'round ID') {
	if (!raw || !/^[1-9][0-9]*$/.test(raw)) throw new BadRequestException(`Invalid ${field}.`);
	const parsed = BigInt(raw);
	if (parsed > POSTGRES_SIGNED_BIGINT_MAX) throw new BadRequestException(`Invalid ${field}.`);
	return parsed;
}

export function parseMarketRoundCursor(raw: string | undefined) {
	return raw === undefined || raw === '' ? undefined : parseMarketRoundId(raw, 'round cursor');
}
