import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptBackendSession, getBackendSession, refreshBackendSession, type BackendSession } from './backendClient';

function session(address: string, expiresAt: string): BackendSession {
	return {
		identity: { id: `identity-${address}`, chain: 'tbc', network: 'testnet', address, role: 'user' },
		csrfToken: 'c'.repeat(64),
		expiresAt,
	};
}

test('an older cookie refresh cannot overwrite a newer verified login', async (context) => {
	const originalFetch = globalThis.fetch;
	context.after(() => { globalThis.fetch = originalFetch; });
	let release!: (response: Response) => void;
	globalThis.fetch = (() => new Promise<Response>((resolve) => { release = resolve; })) as typeof fetch;

	const staleRefresh = refreshBackendSession();
	const current = session('wallet-one', '2099-01-01T00:00:00.000Z');
	acceptBackendSession(current);
	release(new Response(JSON.stringify({ data: null }), {
		status: 200,
		headers: { 'Content-Type': 'application/json' },
	}));

	assert.equal(await staleRefresh, current);
	assert.equal(getBackendSession(), current);
});
