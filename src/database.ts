import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { StoredMessage } from './message.ts';

export class MessageDatabase {
  private readonly database: DatabaseSync;
  private readonly insertStatement: StatementSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.database = new DatabaseSync(path);
    try {
      this.database.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS group_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          group_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          timestamp INTEGER NOT NULL,
          text TEXT NOT NULL,
          reply_to_message_id TEXT,
          UNIQUE (group_id, message_id)
        );
        CREATE INDEX IF NOT EXISTS idx_group_messages_timestamp
          ON group_messages (group_id, timestamp, id);
      `);
      this.insertStatement = this.database.prepare(`
        INSERT INTO group_messages (group_id, message_id, timestamp, text, reply_to_message_id)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (group_id, message_id) DO NOTHING
      `);
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  insert(message: StoredMessage): boolean {
    return this.insertStatement.run(message.groupId, message.messageId, message.timestamp,
      message.text, message.replyToMessageId).changes === 1;
  }

  // Report migrations use the same WAL connection as the collector schema.
  connection(): DatabaseSync {
    return this.database;
  }

  close(): void {
    this.database.close();
  }
}
