import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { Coverage, recoverGap } from '../src/coverage.ts';
import { MessageDatabase } from '../src/database.ts';
import { persistAllowedGroupMessage } from '../src/ingest.ts';
import { runOneBotReceiver } from '../src/onebot.ts';
import { MOCK_ALLOWED_GROUP, MOCK_OTHER_GROUP, mockGroupEvent } from './mock-onebot.ts';

const groups = new Set([MOCK_ALLOWED_GROUP]);

test('[MOCK] an outage spans the last observed health and stays pending across collector reinitialization', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const coverage = new Coverage(db);
    assert.deepEqual(coverage.online(groups, 100), []);
    coverage.down(groups);
    coverage.down(groups);
    const recovered = new Coverage(db);
    const gaps = recovered.online(groups, 130);
    assert.deepEqual(gaps.map((g) => [g.since, g.until]), [[100, 130]]);
    recovered.complete(gaps[0].id, 'partial');
    assert.deepEqual(recovered.online(groups, 160), []);
    assert.equal(db.prepare('SELECT status FROM collector_gaps').get()?.status, 'partial');
  } finally { db.close(); }
});

test('[MOCK] history pages use the allowlisted group and share live SQLite deduplication', async () => {
  const db = new MessageDatabase(':memory:');
  const ingest = (m: unknown) => persistAllowedGroupMessage(m, groups, db);
  const message = (id: number, time: number, group = MOCK_ALLOWED_GROUP) => mockGroupEvent({ message_id: id, message_seq: id, time, group_id: group });
  const gap = { id: 1, group_id: MOCK_ALLOWED_GROUP, since: 100, until: 130 };
  try {
    assert.equal(ingest(message(8, 120)), 'stored');
    let requests = 0;
    const outcome = await recoverGap(async (action, params) => {
      assert.equal(action, 'get_group_msg_history');
      assert.equal(params?.group_id, MOCK_ALLOWED_GROUP);
      if (++requests === 1) return { messages: [message(8, 120), message(9, 125), message(10, 140)] };
      assert.equal(params?.message_seq, 7);
      return { messages: [message(7, 110), message(6, 99)] };
    }, gap, ingest);
    assert.equal(outcome, 'boundary_seen');
    assert.equal(await recoverGap(async () => ({ messages: [message(2, 102, MOCK_OTHER_GROUP)] }), gap, ingest), 'partial');
    assert.deepEqual(db.connection().prepare('SELECT message_id FROM group_messages ORDER BY id').all().map((r) => r.message_id), ['8', '9', '7']);
  } finally { db.close(); }
});

test('[MOCK] read-only OneBot status RPC is matched by echo and sends no write actions', { timeout: 5000 }, async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const stop = new AbortController();
  const actions: string[] = [];
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    server.on('connection', (ws) => ws.on('message', (wire) => {
      const request = JSON.parse(String(wire));
      actions.push(request.action);
      ws.send(JSON.stringify({ status: 'ok', retcode: 0, echo: request.echo, data: { online: true } }));
    }));
    await runOneBotReceiver({ url: new URL(`ws://127.0.0.1:${address.port}`), signal: stop.signal, onEvent() {}, onState() {},
      onSession: async (read) => { assert.deepEqual(await read('get_status'), { online: true }); stop.abort(); } });
    assert.deepEqual(actions, ['get_status']);
  } finally {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
