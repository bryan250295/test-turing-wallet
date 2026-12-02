import { Module } from '@nestjs/common';
import { MarketController } from './market.controller';
import { MarketRoundRecorderService } from './market-round-recorder.service';
import { MarketLearningRoundsRepository } from './market-rounds.repository';
import { MarketService } from './market.service';
import { MarketOracleRuntimeService } from './market-oracle-runtime.service';

@Module({
	controllers: [MarketController],
	providers: [MarketService, MarketLearningRoundsRepository, MarketRoundRecorderService, MarketOracleRuntimeService],
	exports: [MarketService, MarketOracleRuntimeService],
})
export class MarketModule {}
