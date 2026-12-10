import { randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';

export type Row = { pk: string; sk: string; [key: string]: any };
type Key = Pick<Row, 'pk' | 'sk'>;
type Match = number | 'absent';
export type Op =
  | { put: Row; if?: Match }
  | { del: Key; if?: Match }
  | { check: Key; if: Match };
type Query = {
  prefix?: string;
  after?: string;
  before?: string;
  reverse?: boolean;
  limit?: number;
};
export interface Store {
  get(pk: string, sk: string): Promise<Row | undefined>;
  query(pk: string, options?: Query): Promise<{ items: Row[]; next?: string }>;
  write(ops: Op[]): Promise<void>;
}
export class Conflict extends Error {
  constructor() {
    super('Record changed concurrently');
  }
}
function version() {
  return randomInt(1, 2 ** 47);
}
function pageSize(options: Query) {
  return Math.max(1, Math.min(1000, options.limit ?? 100));
}
function key(op: Op) {
  return 'put' in op ? op.put : 'del' in op ? op.del : op.check;
}

export class LocalStore implements Store {
  private db: DatabaseSync;
  private nextPrune = 0;
  constructor(path = ':memory:') {
    if (path !== ':memory:')
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS records (pk TEXT, sk TEXT, data TEXT NOT NULL, PRIMARY KEY(pk,sk)) WITHOUT ROWID',
    );
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS records_ttl ON records(json_extract(data,'$.ttl')) WHERE json_extract(data,'$.ttl') IS NOT NULL",
    );
  }
  private pruneExpired() {
    if (Date.now() < this.nextPrune) return;
    this.db
      .prepare(
        "DELETE FROM records WHERE (pk,sk) IN (SELECT pk,sk FROM records WHERE json_extract(data,'$.ttl') <= ? LIMIT 250)",
      )
      .run(Math.floor(Date.now() / 1000));
    this.nextPrune = Date.now() + 60000;
  }
  private read(pk: string, sk: string): Row | undefined {
    const found = this.db
      .prepare('SELECT data FROM records WHERE pk=? AND sk=?')
      .get(pk, sk);
    return found ? JSON.parse(String(found.data)) : undefined;
  }
  async get(pk: string, sk: string) {
    return this.read(pk, sk);
  }
  async query(pk: string, o: Query = {}) {
    const predicates = ['pk=?'],
      args: (string | number)[] = [pk];
    if (o.prefix) {
      predicates.push('sk>=? AND sk<?');
      args.push(o.prefix, o.prefix + '\u{10ffff}');
    }
    if (o.after) {
      predicates.push(o.reverse ? 'sk<?' : 'sk>?');
      args.push(o.after);
    }
    if (o.before) {
      predicates.push('sk<?');
      args.push(o.before);
    }
    const count = pageSize(o);
    const results = this.db
      .prepare(
        'SELECT data FROM records WHERE ' +
          predicates.join(' AND ') +
          ' ORDER BY sk ' +
          (o.reverse ? 'DESC' : 'ASC') +
          ' LIMIT ?',
      )
      .all(...args, count + 1);
    const items: Row[] = results
      .slice(0, count)
      .map((r) => JSON.parse(String(r.data)));
    return {
      items,
      next: results.length > count ? items.at(-1)?.sk : undefined,
    };
  }
  async write(ops: Op[]) {
    if (!ops.length) return;
    this.pruneExpired();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const op of ops) {
        const { pk, sk } = key(op);
        const expected = op.if;
        if (expected !== undefined) {
          const existing = this.read(pk, sk);
          if (expected === 'absent' ? !!existing : existing?.rev !== expected)
            throw new Conflict();
        }
        if ('put' in op)
          this.db
            .prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)')
            .run(pk, sk, JSON.stringify({ ...op.put, rev: version() }));
        if ('del' in op)
          this.db
            .prepare('DELETE FROM records WHERE pk=? AND sk=?')
            .run(pk, sk);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  close() {
    this.db.close();
  }
}

export class DynamoStore implements Store {
  private db = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  constructor(private table: string) {}
  async get(pk: string, sk: string) {
    const r = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk, sk },
        ConsistentRead: true,
      }),
    );
    return r.Item as Row | undefined;
  }
  async query(pk: string, o: Query = {}) {
    const values: Record<string, unknown> = { ':pk': pk };
    let condition = 'pk = :pk';
    if (o.before && o.prefix) {
      if (o.before <= o.prefix) return { items: [] };
      values[':lo'] = o.prefix;
      values[':hi'] = [o.before, o.prefix + '\u{10ffff}'].sort()[0];
      condition += ' AND sk BETWEEN :lo AND :hi';
    } else if (o.prefix) {
      condition += ' AND begins_with(sk,:prefix)';
      values[':prefix'] = o.prefix;
    } else if (o.before) {
      condition += ' AND sk < :hi';
      values[':hi'] = o.before;
    }
    const result = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: condition,
        ExpressionAttributeValues: values,
        ScanIndexForward: !o.reverse,
        Limit: pageSize(o),
        ConsistentRead: true,
        ExclusiveStartKey: o.after ? { pk, sk: o.after } : undefined,
      }),
    );
    return {
      items: ((result.Items ?? []) as Row[]).filter((r) => r.sk !== o.before),
      next: result.LastEvaluatedKey?.sk as string | undefined,
    };
  }
  async write(ops: Op[]) {
    if (!ops.length) return;
    const TransactItems = ops.map((op) => {
      const base = {
        TableName: this.table,
        ConditionExpression:
          op.if === 'absent'
            ? 'attribute_not_exists(pk)'
            : typeof op.if === 'number'
              ? 'rev = :rev'
              : undefined,
        ExpressionAttributeValues:
          typeof op.if === 'number' ? { ':rev': op.if } : undefined,
      };
      if ('put' in op)
        return { Put: { ...base, Item: { ...op.put, rev: version() } } };
      if ('del' in op) return { Delete: { ...base, Key: op.del } };
      return {
        ConditionCheck: {
          ...base,
          Key: op.check,
          ConditionExpression: base.ConditionExpression!,
        },
      };
    });
    try {
      await this.db.send(new TransactWriteCommand({ TransactItems }));
    } catch (e) {
      const err = e as {
        name?: string;
        CancellationReasons?: { Code?: string }[];
      };
      if (
        err.name === 'TransactionConflictException' ||
        (err.name === 'TransactionCanceledException' &&
          err.CancellationReasons?.some(
            (r) =>
              r.Code === 'ConditionalCheckFailed' ||
              r.Code === 'TransactionConflict',
          ))
      )
        throw new Conflict();
      throw e;
    }
  }
}
export function createStore(): Store {
  if (process.env.TABLE_NAME) return new DynamoStore(process.env.TABLE_NAME);
  if (process.env.AWS_LAMBDA_FUNCTION_NAME)
    throw new Error('TABLE_NAME is required in Lambda');
  return new LocalStore(
    process.env.LOCAL_DB_PATH ?? resolve('.local', 'agentfeed.sqlite'),
  );
}
