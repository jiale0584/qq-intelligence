import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { record } from './message.ts';

export type ReadAction = 'get_status' | 'get_group_info' | 'get_group_msg_history';
export type ReadOneBot = (action: ReadAction, params?: Record<string, unknown>) => Promise<unknown>;

interface ReceiverOptions {
  url: URL;
  token?: string;
  signal: AbortSignal;
  onEvent(event: unknown): void;
  onState(state: 'connected' | 'disconnected'): void;
  onSession?(read: ReadOneBot, signal: AbortSignal): Promise<void>;
  retryMs?: number;
}

function receiveOnce(options: ReceiverOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const { signal } = options;
    if (signal.aborted) return resolve();
    const socket = new WebSocket(options.url, {
      headers: options.token ? { Authorization: `Bearer ${options.token}` } : undefined,
      handshakeTimeout: 10_000,
      maxPayload: 1024 * 1024,
      perMessageDeflate: false,
    });
    let gotPong = true;
    let fatal: { error: unknown } | undefined;
    const session = new AbortController();
    const pending = new Map<string, (reply?: Record<string, unknown>) => void>();
    const read: ReadOneBot = (action, params) => new Promise((resolveRead, rejectRead) => {
      if (!['get_status', 'get_group_info', 'get_group_msg_history'].includes(action) || socket.readyState !== WebSocket.OPEN) {
        rejectRead(new Error('OneBot read unavailable')); return;
      }
      const echo = randomUUID();
      const timer = setTimeout(() => done(), 8_000);
      function done(reply?: Record<string, unknown>) {
        clearTimeout(timer);
        pending.delete(echo);
        if (reply?.retcode === 0 && reply.status === 'ok') resolveRead(reply.data);
        else rejectRead(new Error('OneBot read failed'));
      }
      pending.set(echo, done);
      socket.send(JSON.stringify({ action, params: params ?? {}, echo }), (error) => { if (error) done(); });
    });
    const stop = () => socket.terminate();
    const heartbeat = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (!gotPong) return stop();
      gotPong = false;
      socket.ping();
    }, 30_000);
    signal.addEventListener('abort', stop, { once: true });
    socket.on('open', () => {
      options.onState('connected');
      options.onSession?.(read, session.signal).catch((error) => {
        if (!session.signal.aborted) { fatal = { error }; stop(); }
      });
    });
    socket.on('pong', () => { gotPong = true; });
    // ws also emits close on connection errors; never log an untrusted error payload.
    socket.on('error', () => {});
    socket.on('close', () => {
      clearInterval(heartbeat);
      session.abort();
      for (const finish of pending.values()) finish();
      signal.removeEventListener('abort', stop);
      try { options.onState('disconnected'); } catch (error) { fatal ??= { error }; }
      if (fatal) reject(fatal.error); else resolve();
    });
    socket.on('message', (frame, binary) => {
      if (binary || !Buffer.isBuffer(frame)) return;
      let event: unknown;
      try { event = JSON.parse(frame.toString('utf8')); } catch { return; }
      const reply = record(event);
      if (typeof reply?.echo === 'string' && pending.has(reply.echo)) {
        pending.get(reply.echo)!(reply); return;
      }
      try { options.onEvent(event); } catch (error) {
        fatal = { error };
        stop();
      }
    });
  });
}

export async function runOneBotReceiver(options: ReceiverOptions): Promise<void> {
  while (!options.signal.aborted) {
    await receiveOnce(options);
    if (!options.signal.aborted) {
      try { await delay(options.retryMs ?? 5_000, undefined, { signal: options.signal }); }
      catch (error) { if (!options.signal.aborted) throw error; }
    }
  }
}
