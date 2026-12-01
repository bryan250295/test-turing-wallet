import { lazy, Suspense } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import useWalletSession from './hooks/useWalletSession';

const WalletPage = lazy(() => import('./pages/WalletPage'));
const UtxoPage = lazy(() => import('./pages/UtxoPage'));
const TransactionPage = lazy(() => import('./pages/TransactionPage'));
const MarketPage = lazy(() => import('./pages/MarketPage'));
const BridgeLabPage = lazy(() => import('./pages/BridgeLabPage'));
const CreateBridgingOrderPage = lazy(() => import('./pages/CreateBridgingOrderPage'));
const BridgeTransferDetailsPage = lazy(() => import('./pages/BridgeTransferDetailsPage'));

export default function App() {
	const session = useWalletSession();
	const location = useLocation();

	return (
		<main>
			<header className="site-header">
				<span className="site-brand">TBC Devnet</span>
				<nav className="top-menu" aria-label="Main navigation">
					<NavLink to="/wallet">Wallet</NavLink>
					<NavLink to="/utxo">UTXO List</NavLink>
					<NavLink to="/transaction">Transaction History</NavLink>
					<NavLink to="/market">Market</NavLink>
					<NavLink className={({ isActive }) => isActive || location.pathname.startsWith('/create_bridging_order') || location.pathname.startsWith('/bridge-transfer') ? 'top-menu-current' : undefined} to="/bridge-lab">Bridge</NavLink>
				</nav>
			</header>
			<Suspense fallback={<section className="card" role="status"><p>Loading page…</p></section>}>
				<Routes>
					<Route path="/" element={<Navigate to="/wallet" replace />} />
					<Route path="/wallet" element={<WalletPage session={session} />} />
					<Route path="/transaction" element={<TransactionPage session={session} />} />
					<Route path="/market" element={<MarketPage />} />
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
