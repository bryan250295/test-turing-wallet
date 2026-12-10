import { reviewMarketMetadata } from '../src/market/market-metadata-drift';

async function main() {
	const review = await reviewMarketMetadata();
	process.stdout.write(`${JSON.stringify(review, null, 2)}\n`);
	if (!review.summary.allMatch) process.exitCode = 1;
}

void main().catch((error: unknown) => {
	const message = error instanceof Error ? error.message : 'Unknown metadata review failure.';
	process.stderr.write(`Market metadata review could not run: ${message}\n`);
	process.exitCode = 1;
});
