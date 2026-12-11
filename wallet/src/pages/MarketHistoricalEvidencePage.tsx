import { Link } from 'react-router-dom';
import HistoricalThresholdEvidence from '../components/market/HistoricalThresholdEvidence';

export default function MarketHistoricalEvidencePage() {
	return (
		<section className="card history-card oracle-market-page">
			<header className="history-titlebar">
				<div>
					<p className="eyebrow">ORACLE LEARNING LAB</p>
					<h1>Historical Quality Evidence</h1>
					<p className="intro">Review historical learning-round quality and reliability evidence.</p>
				</div>
				<Link className="history-secondary market-back-link" to="/market">Back to Market</Link>
			</header>
			<HistoricalThresholdEvidence />
		</section>
	);
}
