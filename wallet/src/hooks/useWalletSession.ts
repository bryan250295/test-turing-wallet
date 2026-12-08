import { getErrorMessage } from '../utils/errors';
import type { WalletAddresses, WalletInfo, WalletNetwork, WalletResult } from '../types/wallet';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTuringWallet } from 'turing-wallet-provider';
import { logAction } from '../services/actionLog';
import { createLatestRequestGate } from '../utils/latestRequestGate';
import useBackendSession from './useBackendSession';
import type { WalletLoginAttempt } from './useBackendSession';

interface WalletRefreshOptions {
	addresses?: WalletAddresses;
	network?: WalletNetwork;
	clearExisting?: boolean;
}

interface WalletSnapshot {
	addresses?: WalletAddresses;
	address: string;
	network: WalletNetwork | null;
	info: WalletInfo | null;
}

export default function useWalletSession() {
	const wallet = useTuringWallet();
	const [address, setAddress] = useState('');
	const [network, setNetwork] = useState<WalletNetwork | null>(null);
	const [walletInfo, setWalletInfo] = useState<WalletInfo | null>(null);
	const [status, setStatus] = useState('Connect Turing Wallet to get started.');
	const [result, setResult] = useState<WalletResult | null>(null);
	const [busy, setBusy] = useState(false);
	const [connecting, setConnecting] = useState(false);
	const [connectionAttempt, setConnectionAttempt] = useState<WalletLoginAttempt | null>(null);
	const automaticLoginAttempts = useRef(new Set<string>());
	const walletReadGate = useRef(createLatestRequestGate());
	const networkIsDevnet = network?.network === 'tbc' && network?.type === 'testnet';
	const backendAuth = useBackendSession(wallet, address, networkIsDevnet, connecting, connectionAttempt);
	const refreshWalletDetails = useCallback(async ({ addresses, network: networkOverride, clearExisting = false }: WalletRefreshOptions = {}): Promise<WalletSnapshot | null> => {
		const epoch = walletReadGate.current.begin();
		if (clearExisting) {
			setAddress('');
			setNetwork(null);
			setWalletInfo(null);
		}
		if (!wallet.isReady) return null;
		try {
			const [walletAddresses, currentNetwork, info] = await Promise.all([
				addresses !== undefined ? Promise.resolve(addresses) : wallet.getAddress(),
				networkOverride !== undefined ? Promise.resolve(networkOverride) : wallet.getNetwork(),
				wallet.getInfo(),
			]);
			if (!walletReadGate.current.isCurrent(epoch)) return null;
			const normalizedAddresses = walletAddresses as WalletAddresses | undefined;
			const nextAddress = normalizedAddresses?.tbcAddress ?? normalizedAddresses?.addresses?.tbcAddress ?? '';
			const nextNetwork = currentNetwork ?? null;
			const nextInfo = (info as WalletInfo | undefined) ?? null;
			setAddress((current) => current === nextAddress ? current : nextAddress);
			setNetwork((current) => current?.network === nextNetwork?.network && current?.type === nextNetwork?.type ? current : nextNetwork);
			setWalletInfo((current) => current?.name === nextInfo?.name && current?.platform === nextInfo?.platform
				&& current?.version === nextInfo?.version && current?.walletName === nextInfo?.walletName ? current : nextInfo);
			return { addresses: normalizedAddresses, address: nextAddress, network: nextNetwork, info: nextInfo };
		} catch {
			return null;
		}
	}, [wallet]);
	const requestBackendLogin = useCallback((automatic = false) => {
		if (!wallet.isReady || !address || !networkIsDevnet) return false;
		const context = `${address}:tbc:testnet`;
		if (automatic) {
			if (automaticLoginAttempts.current.has(context)) return false;
			automaticLoginAttempts.current.add(context);
		}
		setConnectionAttempt((attempt) => ({ id: (attempt?.id ?? 0) + 1, address }));
		return true;
	}, [address, networkIsDevnet, wallet.isReady]);
	useEffect(() => {
		if (address && networkIsDevnet) automaticLoginAttempts.current.delete(`${address}:tbc:testnet`);
	}, [address, networkIsDevnet]);

	useEffect(() => {
		const onNetworkChanged = (event: Event) => {
			void refreshWalletDetails({ network: (event as CustomEvent<{ network?: WalletNetwork }>).detail?.network });
		};
		const onAccountChanged = (event: Event) => {
			const addresses = (event as CustomEvent<{ addresses?: WalletAddresses }>).detail?.addresses;
			void refreshWalletDetails({ addresses, clearExisting: true });
		};
		const onVisibilityChanged = () => {
			if (document.visibilityState === 'visible') void refreshWalletDetails();
		};
		const onFocus = () => { void refreshWalletDetails(); };

		let readinessPoll: number | undefined;
		let accountPoll: number | undefined;
		window.addEventListener('TuringNetworkChanged', onNetworkChanged);
		window.addEventListener('TuringAccountChanged', onAccountChanged);
		window.addEventListener('focus', onFocus);
		document.addEventListener('visibilitychange', onVisibilityChanged);
		if (wallet.isReady) {
			void refreshWalletDetails();
			// Extension events are the fast path. This low-frequency visible-page
			// reconciliation is a fallback for browsers that drop a side-panel event.
			accountPoll = window.setInterval(() => {
				if (document.visibilityState === 'visible') void refreshWalletDetails();
			}, 2_000);
		} else {
			readinessPoll = window.setInterval(async () => {
				if (await refreshWalletDetails()) window.clearInterval(readinessPoll);
			}, 500);
		}
		return () => {
			walletReadGate.current.invalidate();
			if (readinessPoll) window.clearInterval(readinessPoll);
			if (accountPoll) window.clearInterval(accountPoll);
			window.removeEventListener('TuringNetworkChanged', onNetworkChanged);
			window.removeEventListener('TuringAccountChanged', onAccountChanged);
			window.removeEventListener('focus', onFocus);
			document.removeEventListener('visibilitychange', onVisibilityChanged);
		};
	}, [wallet.isReady, refreshWalletDetails]);

	async function connect() {
		let logData: unknown;
		const recordStatus = (message: string) => {
			setStatus(message);
			if (logData === undefined) logData = { status: message };
		};
		try {
			setConnecting(true);
			setResult(null);
			setAddress('');
			setNetwork(null);
			setWalletInfo(null);
			if (!wallet.isReady) {
				recordStatus('Turing Wallet was not detected. Open this URL inside the Turing Wallet mobile DApp browser, not Safari or Chrome.');
				return;
			}

			setBusy(true);
			try {
				const connectResult = await wallet.connect();
				logData = { response: connectResult };
				const snapshot = await refreshWalletDetails({ addresses: connectResult as WalletAddresses | undefined });
				if (!snapshot) {
					recordStatus('Connected. Refreshing the latest wallet selection…');
					return;
				}
				const { address: connectedAddress, network: currentNetwork, info } = snapshot;
				logData = { response: connectResult, addresses: snapshot.addresses, network: currentNetwork, info };
				if (!connectedAddress) {
					recordStatus('Connected, but Turing Wallet did not return a TBC address. Select a TBC account in the extension and reconnect.');
					return;
				}
				if (currentNetwork?.network === 'tbc' && currentNetwork.type === 'testnet') {
					setConnectionAttempt((attempt) => ({ id: (attempt?.id ?? 0) + 1, address: connectedAddress }));
				}
				recordStatus(currentNetwork?.network === 'tbc' && currentNetwork?.type === 'testnet'
					? 'Devnet connected. Review your token details, then mint.'
					: 'Connected, but switch the wallet to TBC Devnet before minting.');
			} catch (error) {
				logData = { error };
				recordStatus(`Connection failed: ${getErrorMessage(error) ?? String(error)}`);
			} finally {
				setBusy(false);
			}
		
		} finally {
			setConnecting(false);
			await logAction('Connect', logData ?? { status: 'No wallet response' });
		}
	}

	return { wallet, address, network, walletInfo, status, setStatus, result, setResult, busy: busy || connecting || backendAuth.pending, setBusy, networkIsDevnet, connect, requestBackendLogin, backendAuth };
}
