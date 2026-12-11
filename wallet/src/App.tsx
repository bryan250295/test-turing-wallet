import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import useWalletSession from './hooks/useWalletSession';

const WalletPage = lazy(() => import('./pages/WalletPage'));
const UtxoPage = lazy(() => import('./pages/UtxoPage'));
const TransactionPage = lazy(() => import('./pages/TransactionPage'));
const MarketPage = lazy(() => import('./pages/MarketPage'));
const MarketSnapshotHistoryPage = lazy(() => import('./pages/MarketSnapshotHistoryPage'));
const MarketHistoricalEvidencePage = lazy(() => import('./pages/MarketHistoricalEvidencePage'));
const MarketDeliveryObservabilityPage = lazy(() => import('./pages/MarketDeliveryObservabilityPage'));
const BridgeLabPage = lazy(() => import('./pages/BridgeLabPage'));
const CreateBridgingOrderPage = lazy(() => import('./pages/CreateBridgingOrderPage'));
const BridgeTransferDetailsPage = lazy(() => import('./pages/BridgeTransferDetailsPage'));

export default function App() {
	const session = useWalletSession();
	const location = useLocation();
	const [marketMenuOpen, setMarketMenuOpen] = useState(false);
	const marketMenuRef = useRef<HTMLDivElement>(null);
	const marketToggleRef = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		if (!marketMenuOpen) return;
		function closeOutside(event: MouseEvent) {
			if (!marketMenuRef.current?.contains(event.target as Node)) setMarketMenuOpen(false);
		}
		function closeOnEscape(event: KeyboardEvent) {
			if (event.key === 'Escape') { setMarketMenuOpen(false); marketToggleRef.current?.focus(); }
		}
		document.addEventListener('click', closeOutside);
		document.addEventListener('keydown', closeOnEscape);
		return () => { document.removeEventListener('click', closeOutside); document.removeEventListener('keydown', closeOnEscape); };
	}, [marketMenuOpen]);

	useEffect(() => { setMarketMenuOpen(false); }, [location.pathname]);

	return (
		<main>
			<header className="site-header">
				<span className="site-brand">TBC Devnet</span>
				<nav className="top-menu" aria-label="Main navigation">
					<NavLink to="/wallet">Wallet</NavLink>
					<NavLink to="/utxo">UTXO List</NavLink>
					<NavLink to="/transaction">Transaction History</NavLink>
					<div ref={marketMenuRef} className={`top-menu-dropdown${location.pathname === '/market' || location.pathname.startsWith('/market/') ? ' current' : ''}`} onPointerEnter={(event) => { if (event.pointerType === 'mouse') setMarketMenuOpen(true); }} onPointerLeave={(event) => { if (event.pointerType === 'mouse') setMarketMenuOpen(false); }}>
						<NavLink to="/market" end>Market</NavLink>
						<button ref={marketToggleRef} type="button" className="top-menu-dropdown-toggle" aria-label="Market pages" aria-expanded={marketMenuOpen} aria-controls="market-navigation-menu" onClick={() => setMarketMenuOpen((open) => !open)}><span aria-hidden="true">▾</span></button>
						{marketMenuOpen && <div id="market-navigation-menu" className="top-menu-submenu">
							<NavLink to="/market" end onClick={() => setMarketMenuOpen(false)}>Market overview</NavLink>
							<NavLink to="/market/backend-snapshot-history" onClick={() => setMarketMenuOpen(false)}>Backend Snapshot History</NavLink>
							<NavLink to="/market/historical-quality-evidence" onClick={() => setMarketMenuOpen(false)}>Historical Quality Evidence</NavLink>
							<NavLink to="/market/websocket-delivery-observability" onClick={() => setMarketMenuOpen(false)}>WebSocket Delivery Observability</NavLink>
						</div>}
					</div>
					<NavLink className={({ isActive }) => isActive || location.pathname.startsWith('/create_bridging_order') || location.pathname.startsWith('/bridge-transfer') ? 'top-menu-current' : undefined} to="/bridge-lab">Bridge</NavLink>
				</nav>
			</header>
			<Suspense fallback={<section className="card" role="status"><p>Loading page…</p></section>}>
				<Routes>
					<Route path="/" element={<Navigate to="/wallet" replace />} />
					<Route path="/wallet" element={<WalletPage session={session} />} />
					<Route path="/transaction" element={<TransactionPage session={session} />} />
					<Route path="/market" element={<MarketPage />} />
					<Route path="/market/backend-snapshot-history" element={<MarketSnapshotHistoryPage />} />
					<Route path="/market/historical-quality-evidence" element={<MarketHistoricalEvidencePage />} />
					<Route path="/market/websocket-delivery-observability" element={<MarketDeliveryObservabilityPage />} />
					<Route path="/bridge-lab" element={<BridgeLabPage session={session} />} />
					<Route path="/create_bridging_order" element={<Navigate to="/bridge-lab?tab=testnet-bridge" replace />} />
					<Route path="/create_bridging_order/:orderId" element={<CreateBridgingOrderPage session={session} />} />
					<Route path="/bridge-transfer/:requestId" element={<BridgeTransferDetailsPage session={session} />} />
					<Route path="/inquiry" element={<Navigate to="/bridge-lab" replace />} />
					<Route path="/utxo" element={<UtxoPage session={session} />} />
					<Route path="*" element={<section className="card"><h1>Page not found</h1><p>Choose a page from the menu above.</p></section>} />
				</Routes>
			</Suspense>
		</main>
	);
}
