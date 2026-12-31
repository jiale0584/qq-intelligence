import { MessageDatabase } from './database.ts';
import { model, type Usage } from './deepseek.ts';
import { render, type Item, type Source, type SourceRow } from './report-content.ts';

interface Job { day: string; after_id: number; high_id: number; next_id: number }
export interface Delivery { day: string; markdown: string; caption: string }
export type Outcome = 'sent' | 'pending' | 'uncertain';

export class ReportStore {
  private messages: MessageDatabase;
  private get db() { return this.messages.connection(); }

  constructor(path: string) {
    this.messages = new MessageDatabase(path);
    try { this.db.exec(`
      CREATE TABLE IF NOT EXISTS report_jobs (
        day TEXT PRIMARY KEY, after_id INTEGER NOT NULL, high_id INTEGER NOT NULL, next_id INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'working' CHECK (state IN ('working','ready')),
        CHECK (after_id <= next_id AND next_id <= high_id)
      );
      CREATE TABLE IF NOT EXISTS report_chunks (
        day TEXT NOT NULL, through_id INTEGER NOT NULL, items TEXT NOT NULL, sources TEXT NOT NULL,
        PRIMARY KEY(day, through_id)
      );
      CREATE TABLE IF NOT EXISTS report_usage (
        id INTEGER PRIMARY KEY, day TEXT NOT NULL, through_id INTEGER NOT NULL, model TEXT NOT NULL,
        request_id TEXT, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
        hit_tokens INTEGER, miss_tokens INTEGER, total_tokens INTEGER NOT NULL,
        estimate_cny REAL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS report_outbox (
        day TEXT PRIMARY KEY, json TEXT NOT NULL, markdown TEXT NOT NULL, caption TEXT NOT NULL,
        delivery TEXT NOT NULL DEFAULT 'pending' CHECK (delivery IN ('pending','sending','sent','uncertain')),
        telegram_id TEXT
      );
    `); } catch (error) { this.messages.close(); throw error; }
  }

  private transaction<T>(f: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = f(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  job(day: string): Job | undefined {
    return this.transaction(() => {
      const working = this.db.prepare(`SELECT day, after_id, high_id, next_id FROM report_jobs WHERE state='working' ORDER BY day LIMIT 1`).get() as unknown as Job | undefined;
      if (working) return working;
      if (this.db.prepare('SELECT 1 FROM report_jobs WHERE day = ?').get(day)) return;
      const after_id = Number(this.db.prepare('SELECT coalesce(max(high_id),0) AS n FROM report_jobs').get()?.n);
      const high_id = Number(this.db.prepare('SELECT coalesce(max(id),0) AS n FROM group_messages').get()?.n);
      if (high_id <= after_id) return;
      this.db.prepare('INSERT INTO report_jobs(day,after_id,high_id,next_id) VALUES (?,?,?,?)').run(day, after_id, high_id, after_id);
      return { day, after_id, high_id, next_id: after_id };
    });
  }

  rows(job: Job): SourceRow[] {
    return this.db.prepare(`SELECT m.id, m.timestamp, substr(m.text,1,4000) AS text,
      (SELECT r.id FROM group_messages r WHERE r.group_id=m.group_id AND r.message_id=m.reply_to_message_id) AS reply_id
      FROM group_messages m WHERE m.id > ? AND m.id <= ? ORDER BY m.id LIMIT 48`)
      .all(job.next_id, job.high_id) as unknown as SourceRow[];
  }

  usage(day: string, through: number, u: Usage): void {
    this.db.prepare(`INSERT INTO report_usage(day,through_id,model,request_id,input_tokens,output_tokens,hit_tokens,miss_tokens,total_tokens,estimate_cny)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(day, through, model, u.requestId, u.input, u.output, u.hit, u.miss, u.total, u.estimatedCny);
  }

  append(job: Job, through: number, items: Item[], sources: Source[]): void {
    this.transaction(() => {
      const changed = this.db.prepare(`UPDATE report_jobs SET next_id=? WHERE day=? AND next_id=? AND state='working'`)
        .run(through, job.day, job.next_id);
      if (changed.changes !== 1) throw new Error('stale report cursor');
      this.db.prepare('INSERT INTO report_chunks VALUES (?,?,?,?)').run(job.day, through, JSON.stringify(items),
        JSON.stringify(sources.map(({ id, time, links, replyTo }) => ({ id, time, links, replyTo }))));
    });
  }

  finish(job: Job): void {
    this.transaction(() => {
      const chunks = this.db.prepare('SELECT items,sources FROM report_chunks WHERE day=? ORDER BY through_id').all(job.day);
      const r = render(job.day, chunks.flatMap((c) => JSON.parse(String(c.items))), chunks.flatMap((c) => JSON.parse(String(c.sources))),
        { from: job.after_id + 1, through: job.high_id });
      this.db.prepare('INSERT INTO report_outbox(day,json,markdown,caption) VALUES (?,?,?,?)')
        .run(job.day, JSON.stringify(r.json, null, 2) + '\n', r.markdown, r.caption);
      const changed = this.db.prepare(`UPDATE report_jobs SET state='ready' WHERE day=? AND state='working' AND next_id=high_id`).run(job.day);
      if (changed.changes !== 1) throw new Error('report is not complete');
    });
  }

  artifacts() {
    return this.db.prepare(`SELECT day,json,markdown FROM report_outbox ORDER BY day`).iterate() as Iterable<{ day: string; json: string; markdown: string }>;
  }

  claim(): Delivery | undefined {
    return this.transaction(() => {
      this.db.exec(`UPDATE report_outbox SET delivery='uncertain' WHERE delivery='sending'`);
      const row = this.db.prepare(`SELECT day,markdown,caption FROM report_outbox WHERE delivery='pending' ORDER BY day LIMIT 1`).get() as unknown as Delivery | undefined;
      if (row) this.db.prepare(`UPDATE report_outbox SET delivery='sending' WHERE day=?`).run(row.day);
      return row;
    });
  }

  settle(day: string, outcome: Outcome, id: string | null = null): void {
    const result = this.db.prepare(`UPDATE report_outbox SET delivery=?,telegram_id=? WHERE day=? AND delivery='sending'`).run(outcome, id, day);
    if (result.changes !== 1) throw new Error('no claimed delivery');
  }

  resolve(day: string, outcome: 'sent' | 'pending'): void {
    const result = this.db.prepare(`UPDATE report_outbox SET delivery=? WHERE day=? AND delivery='uncertain'`).run(outcome, day);
    if (result.changes !== 1) throw new Error('no uncertain delivery');
  }

  status() {
    return { jobs: this.db.prepare(`SELECT j.day,j.after_id,j.high_id,j.next_id,j.state,o.delivery FROM report_jobs j LEFT JOIN report_outbox o USING(day) ORDER BY j.day DESC LIMIT 20`).all(),
      coverage: this.db.prepare(`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='collector_gaps'`).get()
        ? this.db.prepare('SELECT id,since,until,status FROM collector_gaps ORDER BY id DESC LIMIT 20').all() : [],
      usage: this.db.prepare(`SELECT count(*) AS calls,coalesce(sum(total_tokens),0) AS tokens,
        coalesce(sum(input_tokens),0) AS input_tokens,coalesce(sum(output_tokens),0) AS output_tokens,
        sum(estimate_cny) AS estimated_cny,count(*)-count(estimate_cny) AS calls_without_estimate FROM report_usage`).get() };
  }

  close(): void { this.messages.close(); }
}
