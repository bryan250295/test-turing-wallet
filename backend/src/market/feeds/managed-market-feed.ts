import type { RawData } from 'ws';
import { WebSocket } from 'ws';
import type {
	MarketFeed, MarketFeedCallbacks, MarketFeedId, MarketFeedQuote, MarketFeedState, MarketSourceKey,
} from './market-feed.types';

const RETRY_DELAYS_MS = [1_000, 3_000, 10_000] as const;
const HEARTBEAT_MS = 20_000;
const FIRST_QUOTE_TIMEOUT_MS = 20_000;
const SOURCE_INACTIVITY_TIMEOUT_MS = 90_000;
const STABILITY_WINDOW_MS = 180_000;
const DEFAULT_RECOVERY_COOLDOWN_MS = 5 * 60_000;

export interface ManagedMarketFeedTiming {
	retryDelaysMs: readonly number[];
	heartbeatMs: number;
	firstQuoteTimeoutMs: number;
	sourceInactivityTimeoutMs: number;
	stabilityWindowMs: number;
}

const DEFAULT_TIMING: ManagedMarketFeedTiming = {
	retryDelaysMs: RETRY_DELAYS_MS,
	heartbeatMs: HEARTBEAT_MS,
	firstQuoteTimeoutMs: FIRST_QUOTE_TIMEOUT_MS,
	sourceInactivityTimeoutMs: SOURCE_INACTIVITY_TIMEOUT_MS,
	stabilityWindowMs: STABILITY_WINDOW_MS,
};

export abstract class ManagedMarketFeed implements MarketFeed {
	abstract readonly id: MarketFeedId;
	abstract readonly sourceKeys: readonly MarketSourceKey[];
	protected abstract readonly url: string;
	private callbacks: MarketFeedCallbacks | undefined;
	private socket: WebSocket | undefined;
	private retryTimer: NodeJS.Timeout | undefined;
	private heartbeatTimer: NodeJS.Timeout | undefined;
	private readinessTimer: NodeJS.Timeout | undefined;
	private readonly sourceWatchdogs = new Map<MarketSourceKey, NodeJS.Timeout>();
	private readonly acceptedSourceKeys = new Set<MarketSourceKey>();
	private state: MarketFeedState = 'idle';
	private stateError: string | null = null;
	private retryCount = 0;
	private stopped = false;
	private alive = true;
	private liveSince: number | undefined;
	private fallbackSince = 0;
	private readonly timing: ManagedMarketFeedTiming;

	constructor(
		private readonly recoveryCooldownMs = DEFAULT_RECOVERY_COOLDOWN_MS,
		timing: Partial<ManagedMarketFeedTiming> = {},
	) {
		this.timing = { ...DEFAULT_TIMING, ...timing };
		if (this.timing.stabilityWindowMs <= this.timing.sourceInactivityTimeoutMs) {
			throw new Error('Market feed stability window must exceed its source inactivity timeout.');
		}
	}

	start(callbacks: MarketFeedCallbacks) {
		if (this.callbacks || this.stopped) return;
		this.callbacks = callbacks;
		this.connect(false);
	}

	requestRecovery() {
		if (this.stopped || this.state !== 'fallback' || Date.now() - this.fallbackSince < this.recoveryCooldownMs) return;
		this.prepareRecovery();
		this.retryCount = 0;
		this.connect(true);
	}

	stop() {
		if (this.stopped) return;
		this.stopped = true;
		this.clearTimers();
		const socket = this.socket;
		this.socket = undefined;
		if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'Market feed stopped');
		this.setState('stopped', null);
	}

	protected abstract onOpen(socket: WebSocket): void;
	protected abstract onMessage(data: RawData, isBinary: boolean, socket: WebSocket): MarketFeedQuote | readonly MarketFeedQuote[] | null;
	protected sendApplicationHeartbeat(_socket: WebSocket): void {}
	protected prepareRecovery(): void {}
	protected useCompatibilityEndpoint(): boolean { return false; }

	protected text(data: RawData) {
		return typeof data === 'string' ? data : data.toString('utf8');
	}

	private connect(recovery: boolean) {
		if (this.stopped || this.socket) return;
		this.clearTimers();
		this.alive = true;
		this.liveSince = undefined;
		this.acceptedSourceKeys.clear();
		this.setState(recovery || this.retryCount > 0 ? 'retrying' : 'connecting', null);
		const socket = new WebSocket(this.url, { handshakeTimeout: 10_000, maxPayload: 1024 * 1024, perMessageDeflate: false });
		this.socket = socket;

		socket.once('open', () => {
			if (this.stopped || socket !== this.socket) return;
			try { this.onOpen(socket); }
			catch { socket.close(1011, 'Subscription failed'); return; }
			this.readinessTimer = setTimeout(() => {
				if (socket === this.socket && !this.allSourcesAccepted()) socket.terminate();
			}, this.timing.firstQuoteTimeoutMs);
			this.readinessTimer.unref();
			this.heartbeatTimer = setInterval(() => {
				if (socket !== this.socket || socket.readyState !== WebSocket.OPEN) return;
				if (!this.alive) { socket.terminate(); return; }
				this.alive = false;
				try {
					socket.ping();
					this.sendApplicationHeartbeat(socket);
				} catch { socket.terminate(); }
			}, this.timing.heartbeatMs);
			this.heartbeatTimer.unref();
		});

		socket.on('pong', () => { this.alive = true; });
		socket.on('message', (data, isBinary) => {
			if (this.stopped || socket !== this.socket) return;
			this.alive = true;
			try {
				const parsed = this.onMessage(data, isBinary, socket);
				if (!parsed) return;
				const quotes = Array.isArray(parsed) ? parsed : [parsed];
				if (!quotes.length) return;
				for (const quote of quotes) {
					const accepted = this.callbacks?.onQuote(quote) ?? false;
					if (!accepted || !this.sourceKeys.includes(quote.key)) continue;
					this.acceptedSourceKeys.add(quote.key);
					this.armSourceWatchdog(quote.key, socket);
				}
				if (!this.allSourcesAccepted()) return;
				this.liveSince ??= Date.now();
				if (this.readinessTimer) clearTimeout(this.readinessTimer);
				this.readinessTimer = undefined;
				this.setState('live', null);
			} catch {
				socket.close(1008, 'Invalid market feed message');
			}
		});
		socket.once('error', () => undefined);
		socket.once('close', (code) => this.handleClose(socket, code));
	}

	private handleClose(socket: WebSocket, code: number) {
		if (socket !== this.socket) return;
		const wasStable = this.liveSince !== undefined
			&& Date.now() - this.liveSince >= this.timing.stabilityWindowMs;
		this.liveSince = undefined;
		if (wasStable) this.retryCount = 0;
		this.socket = undefined;
		this.clearTimers();
		if (this.stopped) return;
		if (this.retryCount < this.timing.retryDelaysMs.length) {
			const delay = this.timing.retryDelaysMs[this.retryCount++];
			this.setState('retrying', `WebSocket closed (${code}); bounded reconnect scheduled.`);
			this.retryTimer = setTimeout(() => {
				this.retryTimer = undefined;
				this.connect(true);
			}, delay);
			this.retryTimer.unref();
			return;
		}
		if (this.useCompatibilityEndpoint()) {
			this.retryCount = 0;
			this.setState('retrying', 'Primary WebSocket unavailable; trying the compatibility stream.');
			this.retryTimer = setTimeout(() => {
				this.retryTimer = undefined;
				this.connect(true);
			}, 1_000);
			this.retryTimer.unref();
			return;
		}
		this.fallbackSince = Date.now();
		this.setState('fallback', 'WebSocket reconnect limit reached; REST fallback is active.');
	}

	private setState(state: MarketFeedState, error: string | null) {
		if (state === this.state && error === this.stateError) return;
		this.state = state;
		this.stateError = error;
		this.callbacks?.onState({ feedId: this.id, state, error });
	}

	private allSourcesAccepted() {
		return this.sourceKeys.every((key) => this.acceptedSourceKeys.has(key));
	}

	private armSourceWatchdog(key: MarketSourceKey, socket: WebSocket) {
		const existing = this.sourceWatchdogs.get(key);
		if (existing) clearTimeout(existing);
		const watchdog = setTimeout(() => {
			this.sourceWatchdogs.delete(key);
			if (!this.stopped && socket === this.socket) socket.terminate();
		}, this.timing.sourceInactivityTimeoutMs);
		watchdog.unref();
		this.sourceWatchdogs.set(key, watchdog);
	}

	private clearTimers() {
		if (this.retryTimer) clearTimeout(this.retryTimer);
		if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
		if (this.readinessTimer) clearTimeout(this.readinessTimer);
		for (const watchdog of this.sourceWatchdogs.values()) clearTimeout(watchdog);
		this.retryTimer = undefined;
		this.heartbeatTimer = undefined;
		this.readinessTimer = undefined;
		this.sourceWatchdogs.clear();
	}
}
