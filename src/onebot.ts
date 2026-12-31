import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

interface ReceiverOptions {
  url: URL;
  token?: string;
  signal: AbortSignal;
  onEvent(event: unknown): void;
  onState(state: 'connected' | 'disconnected'): void;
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
    const stop = () => socket.terminate();
    const heartbeat = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (!gotPong) return stop();
      gotPong = false;
      socket.ping();
    }, 30_000);
    signal.addEventListener('abort', stop, { once: true });
    socket.on('open', () => options.onState('connected'));
    socket.on('pong', () => { gotPong = true; });
    // ws also emits close on connection errors; never log an untrusted error payload.
    socket.on('error', () => {});
    socket.on('close', () => {
      clearInterval(heartbeat);
      signal.removeEventListener('abort', stop);
      options.onState('disconnected');
      resolve();
    });
    socket.on('message', (frame, binary) => {
      if (binary || !Buffer.isBuffer(frame)) return;
      let event: unknown;
      try { event = JSON.parse(frame.toString('utf8')); } catch { return; }
      try { options.onEvent(event); } catch (error) {
        reject(error);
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
