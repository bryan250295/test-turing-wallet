import { useState } from 'react';
import type { WalletPageProps } from '../types/wallet';
import type { UtxoGroup } from '../types/utxo';
import WalletConnection from '../components/WalletConnection';
import useUtxos from '../hooks/useUtxos';
import { getUtxoGroupTotal, getUtxoOutputAmount, type UtxoAmountDisplay } from '../utils/utxoAmounts';

export default function UtxoPage({ session }: WalletPageProps) {
	return (
		<section className="card">
			<p className="eyebrow">TBC TEST NETWORK ONLY</p>
			<h1>UTXO List</h1>
			<p className="intro">Explore your unspent outputs, grouped by asset.</p>
			<WalletConnection session={session} />
			<p className="status" role="status">{session.status}</p>
			<UtxoList key={`${session.address}:${session.networkIsDevnet}`} address={session.address} networkIsDevnet={session.networkIsDevnet} />
		</section>
	);
}

function shortId(value: string) { return `${value.slice(0, 10)}…${value.slice(-8)}`; }

function CopyValue({ value, label }: { value: string; label: string }) {
	const [message, setMessage] = useState('');
	async function copy() {
		try { await navigator.clipboard.writeText(value); setMessage('Copied'); }
		catch { setMessage('Copy failed; select the text instead'); }
	}
	return <><button type="button" className="utxo-copy" onClick={() => void copy()} aria-label={`Copy ${label}`}>Copy</button><span className="utxo-copy-status" role="status">{message}</span></>;
}

function UtxoAsset({ group, incomplete, display }: { group: UtxoGroup; incomplete: boolean; display: UtxoAmountDisplay }) {
	const symbol = group.id === 'native' ? 'TBC' : group.symbol || 'tokens';
	const unit = display === 'raw' ? group.id === 'native' ? 'satoshis' : 'raw units' : symbol;
	const total = getUtxoGroupTotal(group, display);
	return <details className="utxo-asset">
		<summary className="utxo-asset-summary">
			<span className="utxo-asset-icon" aria-hidden="true">{symbol.slice(0, 1).toUpperCase()}</span>
			<span className="utxo-asset-name"><strong>{group.id === 'native' ? 'TBC' : group.name}</strong><small>{group.id === 'native' ? 'Native coin' : group.symbol || 'Fungible token'} · {group.outputs.length} {group.outputs.length === 1 ? 'UTXO' : 'UTXOs'}</small></span>
			<span className="utxo-asset-total"><strong>{total === null ? 'Unavailable' : `${total} ${unit}`}</strong><small>{incomplete ? 'Loaded data only' : 'Loaded UTXO total'}</small></span>
			<span className="utxo-chevron" aria-hidden="true">⌄</span>
		</summary>
		<div className="utxo-asset-body">
			{group.id !== 'native' && <div className="utxo-contract"><span>Contract</span><code>{group.id}</code><CopyValue value={group.id} label="contract ID" /></div>}
			{total === null && <p className="utxo-amount-warning">Total unavailable: amount or decimal information is missing or inconsistent.</p>}
			{group.outputs.length === 0 && <p>No unspent outputs were returned for this asset.</p>}
			<div className="utxo-output-list">{group.outputs.map((output) => {
				const amount = getUtxoOutputAmount(group, output, display);
				const standardAmount = getUtxoOutputAmount(group, output);
				const rawAmount = getUtxoOutputAmount(group, output, 'raw');
				return <details className="utxo-output" key={`${output.txid}:${output.index}`}>
					<summary className="utxo-output-summary">
						<span><strong>{amount === null ? 'Amount unavailable' : `${amount} ${unit}`}</strong><small><code>{shortId(output.txid)}</code> · output {output.index}</small></span>
						<span className="utxo-output-side"><span className={`utxo-confirmation${output.height === -1 ? ' pending' : ''}`}>{output.height === -1 ? 'Unconfirmed' : typeof output.height === 'number' && Number.isSafeInteger(output.height) && output.height > 0 ? `Block ${output.height}` : 'Height unknown'}</span><span className="utxo-chevron" aria-hidden="true">⌄</span></span>
					</summary>
					<dl className="utxo-output-details">
						<div><dt>TXID</dt><dd><code>{output.txid}</code> <CopyValue value={output.txid} label="transaction ID" /></dd></div>
						<div><dt>Output index</dt><dd>{output.index}</dd></div>
						<div><dt>Amount ({symbol})</dt><dd>{standardAmount === null ? 'Unavailable' : `${standardAmount} ${symbol}`}</dd></div>
						<div><dt>{group.id === 'native' ? 'Raw amount (satoshis)' : 'Raw amount (units)'}</dt><dd>{rawAmount ?? 'Unavailable'}</dd></div>
						{group.id !== 'native' && <><div><dt>Decimals</dt><dd>{output.decimal ?? '—'}</dd></div><div><dt>Attached TBC (satoshis)</dt><dd>{String(output.tbc_value ?? '—')}</dd></div></>}
						{(typeof output.lock_time === 'string' || typeof output.lock_time === 'number' && Number.isFinite(output.lock_time)) && <div><dt>Lock time (API value)</dt><dd>{String(output.lock_time)}</dd></div>}
						<div><dt>Block height</dt><dd>{output.height === -1 ? 'Unconfirmed' : output.height ?? 'Unknown'}</dd></div>
					</dl>
				</details>;
			})}</div>
		</div>
	</details>;
}

function UtxoList({ address, networkIsDevnet }: { address: string; networkIsDevnet: boolean }) {
	const state = useUtxos(address, networkIsDevnet);
	const [display, setDisplay] = useState<UtxoAmountDisplay>('standard');
	if (!address || !networkIsDevnet) return <p className="status">Connect your wallet on TBC Devnet to view unspent outputs.</p>;
	const count = state.groups.reduce((total, group) => total + group.outputs.length, 0);
	return <section className="utxo-panel" aria-labelledby="utxo-heading" aria-busy={state.loading}>
		<div className="utxo-heading"><div><h2 id="utxo-heading">Assets &amp; unspent outputs</h2><p>Expand an asset to inspect its UTXOs.</p></div><button type="button" disabled={state.loading} onClick={state.refresh}>Refresh</button></div>
		<fieldset className="utxo-display-toggle"><legend>Amount display</legend><div><button type="button" aria-pressed={display === 'standard'} onClick={() => setDisplay('standard')}>Standard</button><button type="button" aria-pressed={display === 'raw'} onClick={() => setDisplay('raw')}>Raw units</button></div></fieldset>
		<p className="utxo-load-status" role="status">{state.loading ? 'Loading native TBC, fungible token and supported TUSD UTXOs…' : state.errors.length ? `${count} outputs loaded · Some requests failed; the list is incomplete.` : `${count} outputs loaded · ${state.groups.length} asset ${state.groups.length === 1 ? 'group' : 'groups'}`}</p>
		{state.errors.map((error, index) => <p className="result error" role="alert" key={index}>{error}</p>)}
		{!state.loading && state.groups.length === 0 && <div className="utxo-empty">{state.errors.length ? 'Unable to load asset groups. Refresh to try again.' : 'No asset groups were returned for this address.'}</div>}
		<div className="utxo-assets">{state.groups.map((group) => <UtxoAsset key={group.id} group={group} incomplete={state.errors.length > 0} display={display} />)}</div>
		<p className="utxo-scope">Totals are calculated from loaded outputs, not a complete wallet balance. Outputs may include locked funds and are not necessarily spendable. Includes native TBC, listed fungible tokens and supported TUSD StableCoin outputs; NFTs and other contract types are not included. Token-attached TBC is shown separately.</p>
	</section>;
}
