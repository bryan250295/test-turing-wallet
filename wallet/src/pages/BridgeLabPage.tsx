import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { WalletPageProps } from '../types/wallet';
import HtlcTestnet from '../components/bridge/HtlcTestnet';
import HtlcRequests from '../components/bridge/HtlcRequests';
import type { HtlcRecoveryTarget } from '../types/htlc';
import TestnetBridge from '../components/bridge/TestnetBridge';
import BridgeReconciliation from '../components/bridge/BridgeReconciliation';
import BridgeAdmin from '../components/bridge/BridgeAdmin';

const tabs = [
	{ id: 'testnet-bridge', label: 'Transfer' },
	{ id: 'reconciliation', label: 'Reconciliation' },
	{ id: 'htlc', label: 'Token locks' },
	{ id: 'requests', label: 'My locks' },
	{ id: 'admin', label: 'Admin' },
] as const;

type BridgeTab = typeof tabs[number]['id'];

export default function BridgeLabPage({ session }: WalletPageProps) {
	const [searchParams, setSearchParams] = useSearchParams();
	const activeTab: BridgeTab = tabs.find((tab) => tab.id === searchParams.get('tab'))?.id ?? 'testnet-bridge';
	function setActiveTab(tab: BridgeTab) {
		setSearchParams((previous) => { const next = new URLSearchParams(previous); next.set('tab', tab); return next; });
	}
	const [recoveryTarget, setRecoveryTarget] = useState<HtlcRecoveryTarget>();

	function selectTab(tab: BridgeTab) {
		if (tab === activeTab) return;
		setRecoveryTarget(undefined);
		setActiveTab(tab);
	}

	function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
		const current = tabs.findIndex((tab) => tab.id === activeTab);
		let next: number;
		switch (event.key) {
			case 'ArrowRight': next = (current + 1) % tabs.length; break;
			case 'ArrowLeft': next = (current + tabs.length - 1) % tabs.length; break;
			case 'Home': next = 0; break;
			case 'End': next = tabs.length - 1; break;
			default: return;
		}
		event.preventDefault();
		selectTab(tabs[next].id);
		event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`#bridge-${tabs[next].id}-tab`)?.focus();
	}

	return (
		<section className="card history-card inquiry-page">
			<p className="eyebrow">TESTNET</p>
			<h1>Bridge</h1>
			<p className="intro">Use a shared bridge route, review activity, or manage operator infrastructure.</p>
			<div className="page-tabs bridge-lab-tabs" role="tablist" aria-label="Bridge sections">
				{tabs.map((tab) => (
					<button
						key={tab.id}
						id={`bridge-${tab.id}-tab`}
						type="button"
						role="tab"
						className={activeTab === tab.id ? 'selected' : ''}
						aria-selected={activeTab === tab.id}
						aria-controls={`bridge-${tab.id}-panel`}
						tabIndex={activeTab === tab.id ? 0 : -1}
						onClick={() => selectTab(tab.id)}
						onKeyDown={handleTabKeyDown}
					>
						{tab.label}
					</button>
				))}
			</div>
			<div id="bridge-htlc-panel" role="tabpanel" aria-labelledby="bridge-htlc-tab" hidden={activeTab !== 'htlc'} tabIndex={0}>
				{activeTab === 'htlc' && <HtlcTestnet active session={session} recoveryTarget={recoveryTarget} onClearRecoveryTarget={() => setRecoveryTarget(undefined)} onViewRequests={() => selectTab('requests')} />}
			</div>
			<div id="bridge-testnet-bridge-panel" role="tabpanel" aria-labelledby="bridge-testnet-bridge-tab" hidden={activeTab !== 'testnet-bridge'} tabIndex={0}>
				<TestnetBridge session={session} active={activeTab === 'testnet-bridge'} mode="selection" />
			</div>
			<div id="bridge-reconciliation-panel" role="tabpanel" aria-labelledby="bridge-reconciliation-tab" hidden={activeTab !== 'reconciliation'} tabIndex={0}>
				{activeTab === 'reconciliation' && <BridgeReconciliation session={session} active />}
			</div>
			<div id="bridge-requests-panel" role="tabpanel" aria-labelledby="bridge-requests-tab" hidden={activeTab !== 'requests'} tabIndex={0}>
				{activeTab === 'requests' && <HtlcRequests session={session} active onRecover={(target) => {
					setRecoveryTarget(target);
					setActiveTab('htlc');
				}} />}
			</div>
			<div id="bridge-admin-panel" role="tabpanel" aria-labelledby="bridge-admin-tab" hidden={activeTab !== 'admin'} tabIndex={0}>
				{activeTab === 'admin' && <BridgeAdmin session={session} active />}
			</div>
		</section>
	);
}
