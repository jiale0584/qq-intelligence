import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { MessageDatabase } from '../src/database.ts';
import { persistAllowedGroupMessage } from '../src/ingest.ts';
import { runOneBotReceiver } from '../src/onebot.ts';
import { MOCK_ALLOWED_GROUP, MOCK_OTHER_GROUP, mockGroupEvent } from './mock-onebot.ts';

const allowed = new Set([MOCK_ALLOWED_GROUP]);

test('[MOCK] array event retains text, card resource link and reply, but no sender or media', () => {
  assert.equal(persistAllowedGroupMessage(mockGroupEvent(), allowed, {
    insert(message) {
      assert.deepEqual(message, {
        groupId: MOCK_ALLOWED_GROUP, messageId: '42', timestamp: 1_700_000_000,
        text: '[MOCK] 推理基准示例\nhttps://example.invalid/mock-paper', replyToMessageId: '41',
      });
      return true;
    },
  }), 'stored');
});

test('[MOCK] CQ string supports reply and escapes without keeping mention or image data', () => {
  const event = mockGroupEvent({ message_id: '-42', message: '[CQ:reply,id=41][MOCK] &#91;a&#93;&amp;b[CQ:at,qq=90001][CQ:image,file=unused]' });
  assert.equal(persistAllowedGroupMessage(event, allowed, {
    insert(message) {
      assert.equal(message.messageId, '-42');
      assert.equal(message.replyToMessageId, '41');
      assert.equal(message.text, '[MOCK] [a]&b');
      return true;
    },
  }), 'stored');
});

test('[MOCK] only allowed group messages reach storage', () => {
  const db = { insert: () => assert.fail('unexpected database write') };
  for (const event of [mockGroupEvent({ group_id: MOCK_OTHER_GROUP }), mockGroupEvent({ message_type: 'private' }), mockGroupEvent({ post_type: 'meta_event' })]) {
    assert.equal(persistAllowedGroupMessage(event, allowed, db), 'ignored');
  }
  assert.equal(persistAllowedGroupMessage(mockGroupEvent({ group_id: 1e20 }), allowed, db), 'invalid');
  assert.equal(persistAllowedGroupMessage(mockGroupEvent({ message: [{ type: 'image', data: {} }] }), allowed, db), 'unsupported');
  assert.equal(persistAllowedGroupMessage(mockGroupEvent({ time: 'invalid' }), allowed, db), 'unsupported');
});

test('[MOCK] SQLite deduplicates after reopen and scopes message IDs to the group', (t) => {
  const path = scratchDb(t);
  const first = new MessageDatabase(path);
  try { assert.equal(persistAllowedGroupMessage(mockGroupEvent(), allowed, first), 'stored'); }
  finally { first.close(); }

  const reopened = new MessageDatabase(path);
  try {
    assert.equal(persistAllowedGroupMessage(mockGroupEvent(), allowed, reopened), 'duplicate');
    assert.equal(persistAllowedGroupMessage(mockGroupEvent({ group_id: MOCK_OTHER_GROUP }),
      new Set([...allowed, MOCK_OTHER_GROUP]), reopened), 'stored');
  } finally { reopened.close(); }
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = reader.prepare('SELECT * FROM group_messages ORDER BY id').all();
    assert.deepEqual(rows.map((row) => row.group_id), [MOCK_ALLOWED_GROUP, MOCK_OTHER_GROUP]);
    assert.deepEqual(Object.keys(rows[0]), ['id', 'group_id', 'message_id', 'timestamp', 'text', 'reply_to_message_id']);
    assert.equal(rows[0].reply_to_message_id, '41');
  } finally { reader.close(); }
});

test('[MOCK] loopback OneBot WebSocket filters, reconnects and persists without API actions', { timeout: 5_000 }, async (t) => {
  const db = new MessageDatabase(scratchDb(t));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const stop = new AbortController();
  const received: string[] = [];
  const states: string[] = [];
  const actions: string[] = [];
  let connections = 0;
  t.signal.addEventListener('abort', () => stop.abort(), { once: true });

  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing mock WS address');
    server.on('connection', (ws) => {
      ws.on('message', (wire) => actions.push(wire.toString()));
      if (++connections === 1) {
        ws.send('{invalid JSON');
        ws.send(JSON.stringify(mockGroupEvent({ group_id: MOCK_OTHER_GROUP })));
        ws.send(JSON.stringify(mockGroupEvent()));
        ws.close();
      } else {
        ws.send(JSON.stringify(mockGroupEvent()));
        ws.send(JSON.stringify(mockGroupEvent({ message_id: 43 })));
      }
    });

    await runOneBotReceiver({
      url: new URL(`ws://127.0.0.1:${address.port}`), retryMs: 5, signal: stop.signal,
      onState: (state) => states.push(state),
      onEvent: (event) => {
        received.push(persistAllowedGroupMessage(event, allowed, db));
        if (received.length === 4) stop.abort();
      },
    });
    assert.deepEqual(received, ['ignored', 'stored', 'duplicate', 'stored']);
    assert.deepEqual(states, ['connected', 'disconnected', 'connected', 'disconnected']);
    assert.equal(connections, 2);
    assert.deepEqual(actions, []);
  } finally {
    db.close();
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function scratchDb(t: { after(fn: () => void): void }): string {
  const directory = mkdtempSync(join(tmpdir(), 'qq-intelligence-mock-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'mock-only.db');
}
