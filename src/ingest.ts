import { groupId, normalizeGroupMessage, record, type StoredMessage } from './message.ts';

export type IngestResult = 'ignored' | 'invalid' | 'unsupported' | 'stored' | 'duplicate';

export function persistAllowedGroupMessage(
  input: unknown,
  allowedGroups: ReadonlySet<string>,
  database: { insert(message: StoredMessage): boolean },
): IngestResult {
  const event = record(input);
  if (!event) return 'invalid';
  if (event.post_type !== 'message' || event.message_type !== 'group') return 'ignored';
  const group = groupId(event.group_id);
  if (!group) return 'invalid';
  if (!allowedGroups.has(group)) return 'ignored';

  const message = normalizeGroupMessage(event, group);
  if (!message) return 'unsupported';
  return database.insert(message) ? 'stored' : 'duplicate';
}
