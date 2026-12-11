import { Link } from 'react-router-dom';
import RecentLearningRounds from '../components/market/RecentLearningRounds';

export default function MarketSnapshotHistoryPage() {
	return (
		<section className="card history-card oracle-market-page">
			<header className="history-titlebar">
				<div>
					<p className="eyebrow">ORACLE LEARNING LAB</p>
					<h1>Backend Snapshot History</h1>
					<p className="intro">Review the backend's recent stored market snapshots and quality results.</p>
				</div>
				<Link className="history-secondary market-back-link" to="/market">Back to Market</Link>
			</header>
			<RecentLearningRounds />
		</section>
	);
}
