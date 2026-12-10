import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStore, Conflict } from '../src/store.js';

test('SQLite persists across restart and rolls a partially applied transaction back', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'agentpublish-store-')),
    path = join(directory, 'records.sqlite');
  try {
    const first = new LocalStore(path);
    await first.write([{ put: { pk: 'owner', sk: 'meta', count: 1 } }]);
    first.close();
    const next = new LocalStore(path);
    const record = await next.get('owner', 'meta');
    assert.equal(record?.count, 1);
    await assert.rejects(
      next.write([
        { put: { pk: 'owner', sk: 'post:1' } },
        { put: { pk: 'owner', sk: 'meta' }, if: 'absent' },
      ]),
      Conflict,
    );
    assert.equal(await next.get('owner', 'post:1'), undefined);
    await next.write([{ put: { ...record!, count: 2 }, if: record!.rev }]);
    await assert.rejects(
      next.write([{ del: { pk: 'owner', sk: 'meta' }, if: record!.rev }]),
      Conflict,
    );
    next.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
