import { setTimeout as delay } from 'node:timers/promises';
import { MessageDatabase } from './database.ts';
import { persistAllowedGroupMessage } from './ingest.ts';
import { groupId, record } from './message.ts';
import { runOneBotReceiver } from './onebot.ts';
import { Coverage, recoverGap } from './coverage.ts';

function config() {
  const csv = process.env.QQ_TARGET_GROUP_IDS;
  const ids = (csv ?? '').split(',').map((id) => groupId(id.trim()));
  const url = new URL(process.env.ONEBOT_WS_URL ?? '');
  if (ids.some((id) => id === undefined) || !['ws:', 'wss:'].includes(url.protocol) ||
    url.username || url.password || url.search || url.hash) throw new Error('Invalid collector configuration');
  return {
    groups: new Set(ids as string[]),
    url,
    token: process.env.ONEBOT_ACCESS_TOKEN?.trim(),
    recover: process.env.QQ_HISTORY_BACKFILL === '1',
    dbPath: process.env.QQ_DB_PATH?.trim() || './data/messages.db',
  };
}

async function main(): Promise<void> {
  let options: ReturnType<typeof config>;
  try { options = config(); } catch {
    console.error('Set QQ_TARGET_GROUP_IDS and a valid ONEBOT_WS_URL (no credentials or query string in URL).');
    process.exitCode = 1;
    return;
  }
  process.umask(0o077);
  if (process.argv.includes('--probe')) {
    const stopProbe = new AbortController();
    let success = false;
    const timer = setTimeout(() => stopProbe.abort(), 30_000);
    try {
      await runOneBotReceiver({ ...options, signal: stopProbe.signal, onState() {}, onEvent() {},
        onSession: async (read) => {
          try {
            const status = record(await read('get_status'));
            if (status?.online !== true) return;
            for (const group of options.groups) {
              const data = record(await read('get_group_info', { group_id: group }));
              if (groupId(data?.group_id) !== group) return;
            }
            success = true;
          } catch { /* The probe only emits its verdict. */ }
          finally { stopProbe.abort(); }
        } });
    } finally { clearTimeout(timer); }
    console.log(JSON.stringify({ onlineAndGroupsVerified: success }));
    if (!success) process.exitCode = 1;
    return;
  }
  const signal = new AbortController();
  const stop = () => signal.abort();
  const db = new MessageDatabase(options.dbPath);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    const coverage = new Coverage(db.connection());
    coverage.down(options.groups); // Recover the unobserved interval across collector restarts.
    let accountOnline: boolean | undefined;
    const setOnline = (online: boolean) => {
      if (!online) coverage.down(options.groups);
      if (accountOnline === online) return;
      accountOnline = online;
      console.info(JSON.stringify({ component: 'qq-account', state: online ? 'online' : 'unavailable' }));
    };
    const ingest = (event: unknown) => { persistAllowedGroupMessage(event, options.groups, db); };
    await runOneBotReceiver({
      ...options,
      signal: signal.signal,
      onState: (state) => {
        console.info(JSON.stringify({ component: 'onebot', state }));
        if (state === 'disconnected') setOnline(false);
      },
      onEvent: ingest,
      onSession: async (read, session) => {
        while (!session.aborted) {
          let online = false;
          try { online = record(await read('get_status'))?.online === true; } catch { /* Recorded below. */ }
          if (session.aborted) break;
          setOnline(online);
          if (online) {
            const gaps = coverage.online(options.groups, Math.floor(Date.now() / 1000));
            for (const gap of gaps.slice(0, 1)) {
              const result = options.recover ? await recoverGap(read, gap, (event) => { if (!session.aborted) ingest(event); }) : 'disabled';
              if (!session.aborted) {
                coverage.complete(gap.id, result);
                console.info(JSON.stringify({ component: 'coverage', gapId: gap.id, result }));
              }
            }
          }
          try { await delay(30_000, undefined, { signal: session }); } catch (error) { if (!session.aborted) throw error; }
        }
      },
    });
  } finally {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    db.close();
  }
}

main().catch(() => {
  console.error('Collector stopped due to a storage or runtime error.');
  process.exitCode = 1;
});
