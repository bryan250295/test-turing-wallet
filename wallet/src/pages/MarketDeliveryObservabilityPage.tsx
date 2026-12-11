import { Link } from 'react-router-dom';
import MarketDeliveryDiagnostics from '../components/market/MarketDeliveryDiagnostics';

export default function MarketDeliveryObservabilityPage() {
	return (
		<section className="card history-card oracle-market-page">
			<header className="history-titlebar">
				<div>
					<p className="eyebrow">ORACLE LEARNING LAB</p>
					<h1>WebSocket Delivery Observability</h1>
					<p className="intro">Inspect on-demand, process-local market delivery diagnostics.</p>
				</div>
				<Link className="history-secondary market-back-link" to="/market">Back to Market</Link>
			</header>
			<MarketDeliveryDiagnostics />
		</section>
	);
}
