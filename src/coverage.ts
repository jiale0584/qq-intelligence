import type { DatabaseSync } from 'node:sqlite';
import { groupId, record } from './message.ts';
import type { ReadOneBot } from './onebot.ts';

type Gap = { id: number; group_id: string; since: number; until: number };
export type Recovery = 'boundary_seen' | 'partial' | 'unavailable' | 'disabled';

export class Coverage {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS collector_groups (group_id TEXT PRIMARY KEY,last_ok INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS collector_gaps (id INTEGER PRIMARY KEY,group_id TEXT NOT NULL,since INTEGER NOT NULL,
        until INTEGER,status TEXT NOT NULL DEFAULT 'open');
      CREATE UNIQUE INDEX IF NOT EXISTS one_open_gap ON collector_gaps(group_id) WHERE until IS NULL;`);
  }
  down(groups: ReadonlySet<string>): void {
    const insert = this.db.prepare(`INSERT OR IGNORE INTO collector_gaps(group_id,since)
      SELECT group_id,last_ok FROM collector_groups WHERE group_id=?`);
    for (const group of groups) insert.run(group);
  }
  online(groups: ReadonlySet<string>, now: number): Gap[] {
    const close = this.db.prepare(`UPDATE collector_gaps SET until=max(since,?),status='pending' WHERE group_id=? AND until IS NULL`);
    const tick = this.db.prepare(`INSERT INTO collector_groups VALUES (?,?) ON CONFLICT(group_id) DO UPDATE SET last_ok=excluded.last_ok`);
    for (const group of groups) { close.run(now, group); tick.run(group, now); }
    return (this.db.prepare(`SELECT id,group_id,since,until FROM collector_gaps WHERE status='pending' ORDER BY id LIMIT 32`)
      .all() as unknown as Gap[]).filter((gap) => groups.has(gap.group_id));
  }
  complete(id: number, result: Recovery): void {
    this.db.prepare(`UPDATE collector_gaps SET status=? WHERE id=? AND status='pending'`).run(result, id);
  }
}

export async function recoverGap(read: ReadOneBot, gap: Gap, ingest: (event: unknown) => void): Promise<Recovery> {
  let cursor: number | undefined;
  for (let page = 0; page < 4; page++) {
    let response: unknown;
    try {
      response = await read('get_group_msg_history', { group_id: gap.group_id, count: 20,
        ...(cursor === undefined ? {} : { message_seq: cursor }) });
    } catch { return page ? 'partial' : 'unavailable'; }
    const messages = record(response)?.messages;
    if (!Array.isArray(messages) || !messages.length || messages.length > 20) return page ? 'partial' : 'unavailable';
    let boundary = false, invalid = false;
    const seqs: number[] = [];
    for (const row of messages) {
      const msg = record(row);
      if (!msg || groupId(msg.group_id) !== gap.group_id || msg.message_type !== 'group' ||
          typeof msg.time !== 'number' || !Number.isSafeInteger(msg.time) || msg.time <= 0) { invalid = true; continue; }
      if (msg.time <= gap.since) boundary = true;
      if (msg.time >= gap.since && msg.time <= gap.until) ingest({ ...msg, post_type: 'message' });
      const seq = Number(msg.message_seq);
      if (Number.isSafeInteger(seq) && seq > 0) seqs.push(seq);
    }
    if (invalid) return 'partial';
    if (boundary) return 'boundary_seen'; // No claim of contiguous server history.
    if (seqs.length !== messages.length) return 'partial';
    const next = Math.min(...seqs) - 1;
    if (next < 1 || (cursor !== undefined && next >= cursor)) return 'partial';
    cursor = next;
  }
  return 'partial';
}
