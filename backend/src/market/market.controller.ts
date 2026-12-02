import { Controller, Get, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { parseMarketRoundCursor, parseMarketRoundId, parseMarketRoundLimit } from './market-round-query';
import { MarketLearningRoundsRepository } from './market-rounds.repository';
import { MarketService } from './market.service';

@Controller('api/market')
export class MarketController {
	constructor(
		@Inject(MarketService) private readonly market: MarketService,
		@Inject(MarketLearningRoundsRepository) private readonly rounds: MarketLearningRoundsRepository,
	) {}

	@Get('tbc-usd')
	async tbcUsd() { return { data: await this.market.getTbcUsd() }; }

	@Get('tbc-usd/rounds')
	@Throttle({ default: { limit: 30, ttl: 60_000 } })
	async learningRounds(@Query('limit') limit?: string, @Query('before') before?: string) {
		return { data: await this.rounds.listPublic(parseMarketRoundLimit(limit), parseMarketRoundCursor(before)) };
	}

	@Get('tbc-usd/rounds/:roundId')
	@Throttle({ default: { limit: 60, ttl: 60_000 } })
	async learningRound(@Param('roundId') roundId: string) {
		const round = await this.rounds.findPublic(parseMarketRoundId(roundId));
		if (!round) throw new NotFoundException('Learning round not found.');
		return { data: round };
	}
}
