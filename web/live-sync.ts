export type ConnectionState = 'online' | 'connecting' | 'offline';
export type SyncReason = 'initial' | 'open' | 'resume' | 'poll' | 'reset';
export interface EventStream {
  close(): void;
  onopen: ((event?: any) => void) | null;
  onerror: ((event?: any) => void) | null;
  addEventListener(name: string, handler: (event: any) => void): void;
}
interface Options {
  createStream: () => EventStream;
  sync: (reason: SyncReason) => Promise<void>;
  reset?: () => void;
  update: (event: any) => void;
  state: (state: ConnectionState) => void;
  eventName?: string;
  checkpoint?: (cursor: number) => void;
  readError?: (error: unknown) => void;
  online?: () => boolean;
  visible?: () => boolean;
  now?: () => number;
  random?: () => number;
  retryMs?: number;
  watchdogMs?: number;
  staleMs?: number;
  connectTimeoutMs?: number;
  pollMs?: number;
}
/** UI transport only. Reconnect/snapshot never submit a prompt or repeat a command.
 * The stream and read reconciliation are independent: a failed HTTP snapshot must
 * not tear down a healthy stream, and waking a tab must not replace one either. */
export class LiveSync {
  private stream: EventStream | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  private started = false;
  private paused = false;
  private generation = 0;
  private lastEvent = 0;
  private connectingAt = 0;
  private lastPoll = -Infinity;
  private lastResume = -Infinity;
  private failures = 0;
  private syncing: Promise<void> | null = null;
  private syncVersion = 0;
  private resetPending = false;
  private initialized = false;
  private connected = false;
  private reported: ConnectionState | undefined;
  constructor(private readonly options: Options) {}
  private now() { return this.options.now?.() ?? Date.now(); }
  private online() { return this.options.online?.() ?? true; }
  private available() { return !this.closed && !this.paused && this.online() && (this.options.visible?.() ?? true); }
  private state(state: ConnectionState) { if (state !== this.reported) { this.reported = state; this.options.state(state); } }
  start() {
    if (this.started || this.closed) return;
    this.started = true;
    this.connect();
    this.watchdog = setInterval(() => {
      if (this.closed) return;
      if (!this.online()) { this.offline(); return; }
      if (!this.available()) { clearTimeout(this.retry); this.retry = undefined; return; }
      if (this.stale()) this.recover();
      if (!this.stream && !this.retry && !this.resetPending) this.connect();
      if (this.now() - this.lastPoll >= (this.options.pollMs ?? 15000)) void this.synchronize('poll').catch(() => {});
    }, this.options.watchdogMs ?? 5000);
  }
  private stale() {
    if (!this.stream) return false;
    return this.now() - (this.connected ? this.lastEvent : this.connectingAt) >
      (this.connected ? this.options.staleMs ?? 45000 : this.options.connectTimeoutMs ?? 20000);
  }
  private synchronize(reason: SyncReason): Promise<void> {
    if (!this.available()) return Promise.resolve();
    if (this.syncing) return this.syncing;
    this.lastPoll = this.now();
    this.syncing = (async () => {
      for (;;) {
        const version = this.syncVersion;
        const next = this.resetPending ? 'reset' : this.initialized ? reason : 'initial';
        try { await this.options.sync(next); }
        catch (error) {
          // A reset supersedes an old read even if that old request failed.
          if (version !== this.syncVersion && this.available()) continue;
          if (!this.closed) this.options.readError?.(error);
          throw error;
        }
        if (version !== this.syncVersion && this.available()) continue;
        if (version === this.syncVersion) {
          this.initialized = true;
          if (next === 'reset') this.resetPending = false;
        }
        return;
      }
    })().finally(() => { this.syncing = null; });
    return this.syncing;
  }
  private connect() {
    if (this.closed || this.stream) return;
    if (!this.online()) { this.state('offline'); return; }
    if (!this.available()) { this.state('connecting'); return; }
    clearTimeout(this.retry); this.retry = undefined;
    if (this.resetPending) {
      void this.synchronize('reset').then(() => {
        if (this.available() && !this.resetPending) this.connect();
      }).catch(() => this.schedule());
      return;
    }
    this.connected = false;
    this.state('connecting');
    this.connectingAt = this.now();
    const generation = ++this.generation;
    let stream: EventStream;
    try { stream = this.options.createStream(); }
    catch { this.recover(); return; }
    this.stream = stream;
    const current = () => !this.closed && this.stream === stream && this.generation === generation;
    stream.onopen = () => {
      if (!current()) return;
      this.lastEvent = this.now(); this.connected = true; this.state('online');
      void this.synchronize('open').catch(() => {});
    };
    stream.addEventListener('heartbeat', event => {
      if (!current()) return;
      this.lastEvent = this.now(); this.failures = 0;
      if (this.options.checkpoint) {
        try { const data=JSON.parse(event.data); if (Number.isSafeInteger(data.cursor) && data.cursor >= 0) this.options.checkpoint(data.cursor); } catch {}
      }
    });
    stream.addEventListener(this.options.eventName ?? 'update', event => {
      if (!current()) return;
      this.lastEvent = this.now(); this.failures = 0;
      try { this.options.update(JSON.parse(event.data)); } catch { this.recover(); }
    });
    stream.addEventListener('reset', () => {
      if (!current()) return;
      this.resetPending = true; ++this.syncVersion;
      this.options.reset?.();
      this.recover();
    });
    stream.onerror = () => { if (current()) this.recover(); };
  }
  private disconnect() {
    this.connected = false; ++this.generation;
    this.stream?.close(); this.stream = null;
  }
  private schedule() {
    if (!this.available() || this.retry) return;
    const base = Math.min(15000, (this.options.retryMs ?? 1000) * 2 ** Math.min(this.failures++, 4));
    const jitter = 0.8 + (this.options.random?.() ?? Math.random()) * 0.4;
    this.retry = setTimeout(() => { this.retry = undefined; this.connect(); }, Math.min(15000, base * jitter));
  }
  private recover() {
    if (this.closed) return;
    this.disconnect();
    this.state(this.online() ? 'connecting' : 'offline');
    clearTimeout(this.retry); this.retry = undefined;
    // A reset must finish an authoritative read before opening with the new
    // cursor. Otherwise a slow snapshot creates a permanent reset/retry loop.
    void this.synchronize(this.resetPending ? 'reset' : 'poll').then(() => {
      if (this.available() && !this.resetPending && !this.stream && !this.retry) this.schedule();
    }).catch(() => {});
    this.schedule();
  }
  resume() {
    if (this.closed) return;
    this.paused = false;
    if (!this.online()) { this.offline(); return; }
    if (!this.available()) return;
    const now = this.now();
    // visibilitychange, pageshow and focus commonly arrive in the same turn.
    if (now - this.lastResume >= 1000) {
      this.lastResume = now;
      void this.synchronize('resume').catch(() => {});
    }
    if (this.stale()) this.recover();
    else if (!this.stream) this.connect();
  }
  pause() { this.paused = true; clearTimeout(this.retry); this.retry = undefined; }
  offline() {
    if (this.closed) return;
    clearTimeout(this.retry); this.retry = undefined;
    this.disconnect(); this.state('offline');
  }
  stop() {
    this.closed = true; clearTimeout(this.retry); clearInterval(this.watchdog);
    this.retry = undefined; this.disconnect();
  }
}

/** Bind mobile foreground/BFCache and network changes without reopening a healthy
 * source. The callback flushes any animation-frame work suspended in background. */
export function bindLiveSync(live: LiveSync, onVisible?: () => void) {
  const resume = () => { if (document.visibilityState === 'visible') { onVisible?.(); live.resume(); } };
  const visibility = () => { if (document.visibilityState === 'visible') resume(); else live.pause(); };
  const offline = () => live.offline(), pause = () => live.pause();
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pageshow', resume); window.addEventListener('focus', resume);
  window.addEventListener('online', resume); window.addEventListener('offline', offline);
  window.addEventListener('pagehide', pause);
  return () => {
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pageshow', resume); window.removeEventListener('focus', resume);
    window.removeEventListener('online', resume); window.removeEventListener('offline', offline);
    window.removeEventListener('pagehide', pause);
  };
}

/** A slow pre-reconnect HTTP response cannot roll back a newer streamed terminal state. */
export function acceptSnapshot<T extends { session: { id: string }; cursor: number }>(previous: T | null, incoming: T): T {
  return previous?.session.id === incoming.session.id && previous.cursor > incoming.cursor ? previous : incoming;
}
