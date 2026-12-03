import {
	executeMarketQualityReplayAnchorVerification,
	parseMarketQualityReplayAnchorCliArgs,
} from './anchor-market-quality-replay-v2';

function sanitizedFailureMessage() {
	return 'Market quality replay anchor verification failed: invalid arguments or unreadable, changed, unanchored or tampered evidence.';
}

export async function main(argv = process.argv.slice(2)) {
	const options = parseMarketQualityReplayAnchorCliArgs(argv);
	const result = await executeMarketQualityReplayAnchorVerification(options);
	process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (require.main === module) {
	void main().catch(() => {
		console.error(sanitizedFailureMessage());
		process.exitCode = 1;
	});
}
