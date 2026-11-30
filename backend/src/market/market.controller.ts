import { Controller, Get, Inject } from '@nestjs/common';
import { MarketService } from './market.service';

@Controller('api/market')
export class MarketController {
	constructor(@Inject(MarketService) private readonly market: MarketService) {}

	@Get('tbc-usd')
	async tbcUsd() { return { data: await this.market.getTbcUsd() }; }
}
