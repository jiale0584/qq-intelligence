import { MessageDatabase } from './database.ts';
import { persistAllowedGroupMessage } from './ingest.ts';
import { groupId } from './message.ts';
import { runOneBotReceiver } from './onebot.ts';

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
  const signal = new AbortController();
  const stop = () => signal.abort();
  const db = new MessageDatabase(options.dbPath);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    await runOneBotReceiver({
      ...options,
      signal: signal.signal,
      onState: (state) => console.info(JSON.stringify({ component: 'onebot', state })),
      onEvent: (event) => { persistAllowedGroupMessage(event, options.groups, db); },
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
