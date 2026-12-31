import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { summarize } from './deepseek.ts';
import { prepare } from './report-content.ts';
import { ReportStore } from './report-store.ts';

export function shanghai(now: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map(({ type, value }) => [type, value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, allowed: Number(parts.hour) >= 21 && Number(parts.hour) < 23 };
}

export async function generate(store: ReportStore, day: string, key: string, http = fetch, allowed = () => true) {
  let calls = 0;
  for (let job = store.job(day); job; job = store.job(day)) {
    if (job.next_id === job.high_id) { store.finish(job); continue; }
    const rows = store.rows(job);
    let chars = 0;
    let n = 0;
    for (const row of rows) { chars += row.text.length; if (chars > 24_000) break; n++; }
    const through = rows[n - 1]?.id ?? job.high_id;
    const sources = prepare(rows.slice(0, n));
    if (sources.length && (calls >= 4 || !allowed())) return false;
    if (sources.length) calls++;
    const items = sources.length ? await summarize(sources, key, (u) => store.usage(job.day, through, u), http) : [];
    store.append(job, through, items, sources);
  }
  return true;
}

export function exportReports(store: ReportStore, dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const row of store.artifacts()) {
    for (const [ext, contents] of [['json', row.json], ['md', row.markdown]]) {
      const path = join(dir, `qq-intelligence-${row.day}.${ext}`);
      const temp = `${path}.tmp-${process.pid}`;
      try { writeFileSync(temp, contents, { mode: 0o600, flag: 'wx' }); renameSync(temp, path); }
      finally { rmSync(temp, { force: true }); }
    }
  }
}

const validDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
async function main() {
  process.umask(0o077);
  const [cmd, day, outcome, id] = process.argv.slice(2);
  if (['generate', 'claim'].includes(cmd) && (!shanghai(new Date()).allowed || process.env.QQ_PRODUCTION !== '1')) {
    throw new Error('production action blocked');
  }
  const store = new ReportStore(process.env.QQ_DB_PATH || './data/messages.db');
  try {
    if (cmd === 'generate') {
      const key = process.env.DEEPSEEK_API_KEY?.trim();
      if (!key) throw new Error('dedicated DeepSeek key missing');
      const done = await generate(store, shanghai(new Date()).day, key, fetch, () => shanghai(new Date()).allowed);
      exportReports(store, process.env.QQ_REPORT_DIR || './reports');
      if (!done) process.exitCode = 2;
    } else if (cmd === 'claim') {
      console.log(JSON.stringify(store.claim() ?? null));
    } else if (cmd === 'settle' && validDay(day) && (outcome === 'sent' || outcome === 'uncertain' || outcome === 'pending')) {
      if (outcome === 'sent' && !/^\d+$/.test(id)) throw new Error('Telegram receipt is missing');
      store.settle(day, outcome, outcome === 'sent' ? id : null);
    } else if (cmd === 'resolve' && validDay(day) && (outcome === 'sent' || outcome === 'pending')) {
      store.resolve(day, outcome);
    } else if (cmd === 'status') {
      console.log(JSON.stringify(store.status(), null, 2));
    } else throw new Error('unsupported report command');
  } finally { store.close(); }
}

if (import.meta.main) main().catch(() => {
  // Error URLs, server bodies and chat content must never reach logs.
  console.error('Report command failed. See report status and retry schedule.');
  process.exitCode = 1;
});
