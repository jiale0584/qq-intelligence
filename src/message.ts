export interface StoredMessage {
  groupId: string;
  messageId: string;
  timestamp: number;
  text: string;
  replyToMessageId: string | null;
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function groupId(value: unknown): string | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === 'string' && /^[1-9]\d*$/.test(id) ? id : undefined;
}

function messageId(value: unknown): string | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === 'string' && /^-?\d+$/.test(id) ? id : undefined;
}

function link(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = new URL(value);
    if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
      return value;
    }
  } catch { /* A malformed card URL is not a resource link. */ }
  return undefined;
}

function cardLink(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const meta = record(record(JSON.parse(raw))?.meta);
    for (const key of ['detail_1', 'news']) {
      const card = record(meta?.[key]);
      const url = link(card?.jumpUrl) ?? link(card?.url) ?? link(card?.qqdocurl);
      if (url) return url;
    }
  } catch { /* Ignore a malformed JSON card without dropping the surrounding text. */ }
  return undefined;
}

function unescapeCQ(s: string): string {
  return s.replaceAll('&#91;', '[').replaceAll('&#93;', ']').replaceAll('&amp;', '&');
}

function parseCQ(s: string): unknown[] {
  const parts = s.split(/(\[CQ:[^\]]*\])/);
  return parts.map((part, i) => {
    if (i % 2 === 0) return { type: 'text', data: { text: unescapeCQ(part) } };
    const [type, ...args] = part.slice(4, -1).split(',');
    const data = Object.fromEntries(args.flatMap((arg) => {
      const i = arg.indexOf('=');
      return i > 0 ? [[arg.slice(0, i), unescapeCQ(arg.slice(i + 1).replaceAll('&#44;', ','))]] : [];
    }));
    return { type, data };
  });
}

export function normalizeGroupMessage(event: Record<string, unknown>, group: string): StoredMessage | undefined {
  const id = messageId(event.message_id);
  const timestamp = event.time;
  if (!id || typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp >= 10_000_000_000) return;
  const segments = Array.isArray(event.message) ? event.message
    : typeof event.message === 'string' ? parseCQ(event.message) : [];
  let replyToMessageId: string | null = null;
  const chunks: string[] = [];
  for (const segment of segments) {
    const object = record(segment);
    const data = record(object?.data);
    if (!data) continue;
    switch (object?.type) {
      case 'text': if (typeof data.text === 'string') chunks.push(data.text); break;
      case 'markdown': if (typeof data.content === 'string') chunks.push(data.content); break;
      case 'reply': replyToMessageId ??= messageId(data.id) ?? null; break;
      case 'json': {
        const url = cardLink(data.data);
        if (url) chunks.push(`\n${url}\n`);
        break;
      }
    }
  }
  const text = chunks.join('').trim();
  if (!text) return;
  return { groupId: group, messageId: id, timestamp, text, replyToMessageId };
}
