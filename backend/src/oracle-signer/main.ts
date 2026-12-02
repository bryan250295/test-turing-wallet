import { loadOracleSignerConfig } from './oracle-signer-config';
import { createOracleSignerHttpServer } from './oracle-signer-http';
import { OracleSignerRuntime } from './oracle-signer-runtime';
import { FileOracleSignerCommitStore } from './oracle-signer-store';

async function bootstrap() {
	const config = await loadOracleSignerConfig();
	const runtime = new OracleSignerRuntime({
		context: config.context,
		allowedSigners: config.allowedSigners,
		keyId: config.keyId,
		expectedAddress: config.expectedAddress,
		account: config.account,
		commitStore: new FileOracleSignerCommitStore(config.stateDirectory),
	});
	await runtime.initialize();
	const server = createOracleSignerHttpServer(runtime);
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(config.port, config.host, () => resolve());
	});
	process.stdout.write(`Oracle signer ${config.keyId} ready on ${config.host}:${config.port}.\n`);
	const close = () => server.close(() => { process.exitCode = 0; });
	process.once('SIGINT', close);
	process.once('SIGTERM', close);
}

void bootstrap().catch(() => {
	process.stderr.write('Oracle signer startup failed. Check its public identity, domain, key file and state directory configuration.\n');
	process.exitCode = 1;
});
