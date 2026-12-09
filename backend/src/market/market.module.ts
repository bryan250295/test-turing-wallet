import { Module } from '@nestjs/common';
import { MarketController } from './market.controller';
import { MarketCalibrationEvidenceService } from './market-calibration-evidence.service';
import { MarketRoundRecorderService } from './market-round-recorder.service';
import { MarketLearningRoundsRepository } from './market-rounds.repository';
import { MarketService } from './market.service';
import { MarketOracleRuntimeService } from './market-oracle-runtime.service';
import { MarketWebSocketDeliveryMetricsService } from './market-websocket-delivery-metrics.service';

@Module({
	controllers: [MarketController],
	providers: [MarketService, MarketLearningRoundsRepository, MarketRoundRecorderService, MarketOracleRuntimeService, MarketCalibrationEvidenceService, MarketWebSocketDeliveryMetricsService],
	exports: [MarketService, MarketOracleRuntimeService, MarketWebSocketDeliveryMetricsService],
})
export class MarketModule {}
