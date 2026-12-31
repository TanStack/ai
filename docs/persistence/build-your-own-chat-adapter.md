---
title: Build a Chat Adapter (Advanced)
id: build-your-own-chat-adapter
---

A chat adapter stores the transcript, the run status, and durable approvals in your database.

Write four small stores. This page builds all four against SQLite (the
built-in `node:sqlite` module of Node), in the order an app usually needs them.
Plan about 30 minutes.

Before you start:

- Read [Build your own adapter](./build-your-own-adapter) for the shape of an
  adapter and which stores your app needs.
- Every method signature and invariant is in the
  [store reference](./store-reference).
- The runnable version of this page is in the `examples/ts-react-chat` app, at
  `src/lib/sqlite-persistence.ts`.

## 1. The schema

Four tables, one for each store:

- JSON payloads are text, because SQLite has no JSON column type.
- Timestamps are integers (epoch milliseconds).
- Each table has the key that its store methods look records up by.

```ts
// schema.ts
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS messages (
  thread_id text PRIMARY KEY NOT NULL,
  messages_json text NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  run_id text PRIMARY KEY NOT NULL,
  thread_id text NOT NULL,
  status text NOT NULL,
  started_at integer NOT NULL,
  finished_at integer,
  error text,
  error_code text,
  usage_json text,
  sandbox_key text,
  detached_since integer,
  cancel_requested integer,
  driver_epoch integer,
  parent_run_id text,
  subagent_run_id text,
  agent text,
  name text
);
CREATE INDEX IF NOT EXISTS runs_parent_started
  ON runs (parent_run_id, started_at);
CREATE TABLE IF NOT EXISTS interrupts (
  interrupt_id text PRIMARY KEY NOT NULL,
  run_id text NOT NULL,
  thread_id text NOT NULL,
  status text NOT NULL,
  requested_at integer NOT NULL,
  resolved_at integer,
  payload_json text NOT NULL,
  response_json text
);
CREATE TABLE IF NOT EXISTS metadata (
  scope text NOT NULL,
  key text NOT NULL,
  value_json text NOT NULL,
  PRIMARY KEY (scope, key)
);
`
```

## 2. Messages: full-transcript overwrite

The store has four rules:

- `saveThread` always gets the complete, merged history. It replaces the row.
  It does not append. `withPersistence` does the merge by id, not this store.
- Each message comes back exactly as it was saved, `metadata` included. A tool
  message keeps its [result metadata](../tools/tool-result-metadata): app keys
  (for example `sources`) and the reserved `tanstack` key, with nested values.
  When a client copy replaces a stored tool message, `withPersistence` keeps
  the stored app metadata.
- `loadThread` with no second argument returns the full array. For a thread
  that was never saved, it returns `[]`, never `null`.
- `limit` and `before` are an optional hint. Ignore them and return the full
  array, or return a `MessagePage`. See the
  [store reference](./store-reference#messagestore).

```ts
// message-store.ts
import { DatabaseSync } from 'node:sqlite'
import { defineMessageStore } from '@tanstack/ai-persistence'
import type { ModelMessage } from '@tanstack/ai'

// `defineMessageStore` types the object inline against the contract, so you get
// autocomplete and checking with no separate `: MessageStore` annotation.
export function createMessageStore(db: DatabaseSync) {
  const select = db.prepare(
    'SELECT messages_json FROM messages WHERE thread_id = ?',
  )
  const upsert = db.prepare(
    `INSERT INTO messages (thread_id, messages_json) VALUES (?, ?)
     ON CONFLICT(thread_id) DO UPDATE SET messages_json = excluded.messages_json`,
  )
  return defineMessageStore({
    async loadThread(threadId) {
      const json = select.get(threadId)?.messages_json
      // Unknown thread: return [] (never null). `node:sqlite` types columns as a
      // SQL-value union, so narrow to string before parsing (no cast).
      if (typeof json !== 'string') return []
      const parsed: Array<ModelMessage> = JSON.parse(json)
      return parsed
    },
    async saveThread(threadId, messages) {
      upsert.run(threadId, JSON.stringify(messages))
    },
  })
}
```

The whole array is one JSON text, so `metadata` round-trips with no extra code.
If your schema puts each message in its own row, keep `metadata` in a JSON
column. Do not pick single keys out of it.

## 3. Runs: idempotent create, patch, get

Check the status before you return a [run record](./store-reference#runstore).
A failed run needs both a finish time and an error. A chat child needs all three link fields.

- `createOrResume` is idempotent. If the run id already exists, return the
  stored record unchanged. A resumed run then keeps its `startedAt` and its
  status. `INSERT ... ON CONFLICT DO NOTHING` does this in one statement.
- `update` on an unknown run id does nothing.

```ts
// run-store.ts
import { DatabaseSync } from 'node:sqlite'
import { isRunStatus } from '@tanstack/ai'
import { defineRunStore } from '@tanstack/ai-persistence'
import type { RunRecord, RunStatus } from '@tanstack/ai-persistence'

function mapRun(row: Record<string, unknown>): RunRecord {
  const {
    status,
    parent_run_id: parentRunId,
    subagent_run_id: subagentRunId,
    name,
    agent,
  } = row
  if (!isRunStatus(status)) throw new TypeError('Invalid run status')
  const fields = {
    runId: String(row.run_id),
    threadId: String(row.thread_id),
    startedAt: Number(row.started_at),
    ...(typeof row.usage_json === 'string'
      ? { usage: JSON.parse(row.usage_json) }
      : {}),
    ...(typeof row.sandbox_key === 'string'
      ? { sandboxKey: row.sandbox_key }
      : {}),
    ...(row.detached_since != null
      ? { detachedSince: Number(row.detached_since) }
      : {}),
    // SQLite has no boolean column type; store it as 0/1 in an integer column
    // and convert back here, the same way `detached_since` round-trips epoch ms.
    ...(row.cancel_requested != null
      ? { cancelRequested: Boolean(row.cancel_requested) }
      : {}),
    // The fencing token a takeover bumps. Round-trip it or single-writer
    // fencing silently does nothing: a superseded host re-reads its own epoch,
    // never sees a higher one, and keeps appending to a log it no longer owns.
    ...(row.driver_epoch != null
      ? { driverEpoch: Number(row.driver_epoch) }
      : {}),
  }
  const link =
    typeof agent === 'string' && typeof subagentRunId === 'string'
      ? {
          kind: 'agent' as const,
          agent,
          subagentRunId,
          ...(typeof parentRunId === 'string' ? { parentRunId } : {}),
        }
      : typeof parentRunId === 'string' &&
          typeof subagentRunId === 'string' &&
          typeof name === 'string'
        ? { parentRunId, subagentRunId, name }
        : {}
  const run = { ...fields, ...link }
  if (status === 'running' || status === 'interrupted')
    return { ...run, status }
  const finishedAt = row.finished_at
  if (typeof finishedAt !== 'number')
    throw new TypeError('Missing run finish time')
  if (status !== 'failed') return { ...run, status, finishedAt }
  return {
    ...run,
    status,
    finishedAt,
    error: {
      message:
        typeof row.error === 'string'
          ? row.error
          : 'The run failed without error details.',
      ...(typeof row.error_code === 'string' ? { code: row.error_code } : {}),
    },
  }
}

export function createRunStore(db: DatabaseSync) {
  const select = db.prepare('SELECT * FROM runs WHERE run_id = ?')
  const insert = db.prepare(
    `INSERT INTO runs (
       run_id, thread_id, status, started_at, parent_run_id, subagent_run_id, name,
       agent, finished_at, error, error_code
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(run_id) DO NOTHING`,
  )
  const active = db.prepare(
    `SELECT * FROM runs WHERE thread_id = ? AND status = 'running'
     ORDER BY started_at DESC LIMIT 1`,
  )
  const byThread = db.prepare(
    'SELECT * FROM runs WHERE thread_id = ? ORDER BY started_at ASC',
  )
  const byParent = db.prepare(
    'SELECT * FROM runs WHERE parent_run_id = ? ORDER BY started_at ASC',
  )
  const reclaimable = db.prepare(
    `SELECT * FROM runs WHERE status = 'running' AND detached_since IS NOT NULL
     AND detached_since <= ? ORDER BY started_at ASC`,
  )
  return defineRunStore({
    async createOrResume(input) {
      const existing = select.get(input.runId)
      if (existing) return mapRun(existing)
      const status: RunStatus = input.status ?? 'running'
      insert.run(
        input.runId,
        input.threadId,
        status,
        input.startedAt,
        input.parentRunId ?? null,
        input.subagentRunId ?? null,
        input.name ?? null,
        input.kind === 'agent' && input.name === undefined ? input.agent ?? null : null,
        input.finishedAt ?? null,
        input.error?.message ?? null,
        input.error?.code ?? null,
      )
      const created = select.get(input.runId)
      if (!created) throw new Error('Missing run after insert')
      return mapRun(created)
    },
    async update(runId, patch) {
      const sets: Array<string> = []
      const params: Array<string | number | null> = []
      if (patch.status !== undefined) {
        sets.push('status = ?')
        params.push(patch.status)
      }
      if (patch.status === 'running' || patch.status === 'interrupted') {
        sets.push('finished_at = NULL')
      } else if (patch.finishedAt !== undefined) {
        sets.push('finished_at = ?')
        params.push(patch.finishedAt)
      } else if (patch.status !== undefined) {
        sets.push('finished_at = COALESCE(finished_at, ?)')
        params.push(Date.now())
      }
      if (patch.status !== undefined && patch.status !== 'failed') {
        sets.push('error = NULL', 'error_code = NULL')
      } else if (patch.error !== undefined) {
        sets.push('error = ?', 'error_code = ?')
        params.push(patch.error.message, patch.error.code ?? null)
      }
      if (patch.usage !== undefined) {
        sets.push('usage_json = ?')
        params.push(JSON.stringify(patch.usage))
      }
      // SANDBOX ONLY, skip these four unless you run durable sandboxed runs:
      // https://tanstack.com/ai/latest/docs/persistence/build-a-sandbox-adapter
      // A chat app never writes them and nothing here reads them.
      //
      // They are the fields a caller CLEARS by writing `undefined` explicitly, so
      // these branches key off key presence (`'field' in patch`), not
      // `!== undefined`.
      if ('sandboxKey' in patch) {
        sets.push('sandbox_key = ?')
        params.push(patch.sandboxKey ?? null)
      }
      if ('detachedSince' in patch) {
        sets.push('detached_since = ?')
        params.push(patch.detachedSince ?? null)
      }
      if ('cancelRequested' in patch) {
        sets.push('cancel_requested = ?')
        params.push(
          patch.cancelRequested === undefined
            ? null
            : patch.cancelRequested
              ? 1
              : 0,
        )
      }
      if ('driverEpoch' in patch) {
        sets.push('driver_epoch = ?')
        params.push(patch.driverEpoch ?? null)
      }
      if (sets.length === 0) return
      params.push(runId)
      db.prepare(`UPDATE runs SET ${sets.join(', ')} WHERE run_id = ?`).run(
        ...params,
      )
    },
    async get(runId) {
      const row = select.get(runId)
      return row ? mapRun(row) : null
    },
    // The most recent still-running run for a thread. `reconstructChat` calls
    // this so a hydrating client (a reload, another device, or switching back to
    // a generating thread) learns there is a live run and tails it. Stub it to
    // null and the thread always looks idle on hydrate: the transcript restores,
    // but a reply that was mid-stream never resumes.
    async findActiveRun(threadId) {
      const row = active.get(threadId)
      return row ? mapRun(row) : null
    },
    // Every run for a thread, oldest first. Optional: only needed to render a
    // thread's past agent activity.
    async listByThread(threadId) {
      return byThread.all(threadId).map(mapRun)
    },
    // Child runs for one parent, oldest first. reconstructChat uses this list
    // to put the subagent cards back. Optional, like listByThread.
    async listByParentRun(parentRunId) {
      return byParent.all(parentRunId).map(mapRun)
    },
    // Runs the reaper sweeps: still `running`, and detached since before
    // `now - ttlMs`. `withSandbox`'s detach path sets `detachedSince` for you,
    // and `reapDetachedRuns` from `@tanstack/ai-sandbox` consumes this list;
    // this method only answers the query, scheduling that sweep is the app's
    // job. Optional, like the others above.
    async listReclaimable({ now, ttlMs }) {
      return reclaimable.all(now - ttlMs).map(mapRun)
    },
  })
}
```

When a run resumes, `update` clears its finish time and error. If a terminal patch omits the time, SQLite keeps the stored time or uses the current time.
The `mapRun` helper leaves out absent optional fields and parses the JSON columns.

The four sandbox columns and `listReclaimable` are only for durable sandboxed
runs. A chat app can leave them out. See
[Absent is not the same as explicit undefined](#absent-is-not-the-same-as-explicit-undefined)
before you keep them.

## 4. Interrupts: insert-if-absent, ordered listings

The store has two rules:

- `create` is insert-if-absent. A duplicate interrupt id must never overwrite
  an interrupt that is already resolved.
- Every `list*` method returns records in `requested_at` ascending order. The
  middleware relies on this order.

```ts
// interrupt-store.ts
import { DatabaseSync } from 'node:sqlite'
import { defineInterruptStore } from '@tanstack/ai-persistence'
import type {
  InterruptRecord,
  InterruptStatus,
} from '@tanstack/ai-persistence'

function toInterruptStatus(value: unknown): InterruptStatus {
  switch (value) {
    case 'pending':
    case 'resolved':
    case 'cancelled':
      return value
    default:
      throw new TypeError(`Unexpected interrupt status: ${String(value)}`)
  }
}

function mapInterrupt(row: Record<string, unknown>): InterruptRecord {
  return {
    interruptId: String(row.interrupt_id),
    runId: String(row.run_id),
    threadId: String(row.thread_id),
    status: toInterruptStatus(row.status),
    requestedAt: Number(row.requested_at),
    ...(row.resolved_at != null ? { resolvedAt: Number(row.resolved_at) } : {}),
    payload:
      typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : {},
    ...(typeof row.response_json === 'string'
      ? { response: JSON.parse(row.response_json) }
      : {}),
  }
}

export function createInterruptStore(db: DatabaseSync) {
  const insert = db.prepare(
    `INSERT INTO interrupts
       (interrupt_id, run_id, thread_id, status, requested_at, payload_json, response_json)
     VALUES (?, ?, ?, 'pending', ?, ?, ?)
     ON CONFLICT(interrupt_id) DO NOTHING`,
  )
  const resolveRow = db.prepare(
    `UPDATE interrupts SET status = 'resolved', resolved_at = ?, response_json = ?
     WHERE interrupt_id = ?`,
  )
  const cancelRow = db.prepare(
    `UPDATE interrupts SET status = 'cancelled', resolved_at = ? WHERE interrupt_id = ?`,
  )
  const selectOne = db.prepare('SELECT * FROM interrupts WHERE interrupt_id = ?')
  // Every listing is ORDER BY requested_at ASC, which the middleware relies on.
  const byThread = db.prepare(
    'SELECT * FROM interrupts WHERE thread_id = ? ORDER BY requested_at ASC',
  )
  const pendingByThread = db.prepare(
    `SELECT * FROM interrupts WHERE thread_id = ? AND status = 'pending'
     ORDER BY requested_at ASC`,
  )
  const byRun = db.prepare(
    'SELECT * FROM interrupts WHERE run_id = ? ORDER BY requested_at ASC',
  )
  const pendingByRun = db.prepare(
    `SELECT * FROM interrupts WHERE run_id = ? AND status = 'pending'
     ORDER BY requested_at ASC`,
  )
  return defineInterruptStore({
    async create(record) {
      // Insert-if-absent: a duplicate id must never clobber an already-resolved
      // interrupt back to pending.
      insert.run(
        record.interruptId,
        record.runId,
        record.threadId,
        record.requestedAt,
        JSON.stringify(record.payload),
        record.response === undefined ? null : JSON.stringify(record.response),
      )
    },
    async resolve(interruptId, response) {
      resolveRow.run(
        Date.now(),
        response === undefined ? null : JSON.stringify(response),
        interruptId,
      )
    },
    async cancel(interruptId) {
      cancelRow.run(Date.now(), interruptId)
    },
    async get(interruptId) {
      const row = selectOne.get(interruptId)
      return row ? mapInterrupt(row) : null
    },
    async list(threadId) {
      return byThread.all(threadId).map(mapInterrupt)
    },
    async listPending(threadId) {
      return pendingByThread.all(threadId).map(mapInterrupt)
    },
    async listByRun(runId) {
      return byRun.all(runId).map(mapInterrupt)
    },
    async listPendingByRun(runId) {
      return pendingByRun.all(runId).map(mapInterrupt)
    },
  })
}
```

## 5. Metadata: reject nullish

`(scope, key)` is the identity of a row. A SQL backend cannot store a nullish
value in a `NOT NULL` text column. Reject `null` and `undefined` with a clear
error, so the caller does not get a driver error. Callers clear a value with
`delete`.

```ts
// metadata-store.ts
import { DatabaseSync } from 'node:sqlite'
import { defineMetadataStore } from '@tanstack/ai-persistence'

export function createMetadataStore(db: DatabaseSync) {
  const select = db.prepare(
    'SELECT value_json FROM metadata WHERE scope = ? AND key = ?',
  )
  const upsert = db.prepare(
    `INSERT INTO metadata (scope, key, value_json) VALUES (?, ?, ?)
     ON CONFLICT(scope, key) DO UPDATE SET value_json = excluded.value_json`,
  )
  return defineMetadataStore({
    async get(scope, key) {
      const json = select.get(scope, key)?.value_json
      return typeof json === 'string' ? JSON.parse(json) : null
    },
    async set(scope, key, value) {
      if (value == null) {
        throw new TypeError(
          'Metadata values must be defined, non-null JSON. Use delete() to clear.',
        )
      }
      upsert.run(scope, key, JSON.stringify(value))
    },
    async delete(scope, key) {
      db.prepare('DELETE FROM metadata WHERE scope = ? AND key = ?').run(
        scope,
        key,
      )
    },
  })
}
```

## 6. Assemble the adapter

Open the database, create the tables, and return the stores as an
`AIPersistence`. `defineAIPersistence` keeps the exact store keys in the type
and rejects unknown keys at runtime.

```ts
// sqlite-persistence.ts
import { DatabaseSync } from 'node:sqlite'
import { defineAIPersistence } from '@tanstack/ai-persistence'
import type { ChatPersistence } from '@tanstack/ai-persistence'
// The four store factories and the schema string, each from your own module.
import { createInterruptStore } from './interrupt-store'
import { createMessageStore } from './message-store'
import { createMetadataStore } from './metadata-store'
import { createRunStore } from './run-store'
import { SCHEMA_SQL } from './schema'

export function sqlitePersistence(options: {
  url: string
  migrate?: boolean
}): ChatPersistence {
  const db = new DatabaseSync(options.url)
  if (options.migrate) db.exec(SCHEMA_SQL)
  return defineAIPersistence({
    stores: {
      messages: createMessageStore(db),
      runs: createRunStore(db),
      interrupts: createInterruptStore(db),
      metadata: createMetadataStore(db),
    },
  })
}
```

That is a complete backend.

## 7. Use it in your chat route

Create the `.data` folder. Then pass the adapter to `withPersistence`, the same
as any other persistence:

```ts
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { withPersistence } from '@tanstack/ai-persistence'
import { sqlitePersistence } from './sqlite-persistence'

// Creating tables on open is for local development. See Migrations.
const persistence = sqlitePersistence({
  url: 'file:.data/state.sqlite',
  migrate: true,
})

export async function POST(request: Request) {
  const params = await chatParamsFromRequest(request)
  const stream = chat({
    adapter: openaiText('gpt-6.1-sol'),
    messages: params.messages,
    threadId: params.threadId,
    runId: params.runId,
    ...(params.resume ? { resume: params.resume } : {}),
    middleware: [withPersistence(persistence)],
  })
  return toServerSentEventsResponse(stream)
}
```

Send a message. The `messages` table in `.data/state.sqlite` now holds the
thread. Next, prove the stores with the
[conformance suite](./build-your-own-adapter#verify-with-the-conformance-suite).
Turn on its `'messages.metadata'` check, so that the suite also tests the
metadata of a tool message. See
[Turn on the opt-in checks](./build-your-own-adapter#turn-on-the-opt-in-checks).

## How it works

- `withPersistence` writes the transcript to `messages` and the run status to
  `runs`.
- When a run pauses on an approval, it writes an `interrupts` record. The next
  request must answer it before the thread continues.
- `reconstructChat` calls `findActiveRun` when a client hydrates. If a run is
  still going, the client tails it.
- Other middleware reads and writes `metadata`. Compaction uses it for
  checkpoints.

Need a mutex across workers? Add `withLocks` next to `withPersistence`. See
[Locks](../advanced/locks).

## Advanced

### Absent is not the same as explicit undefined

A patch that omits a key must leave the column alone. A patch that has the key
with the value `undefined` must clear the column.

- Today only `detachedSince` is cleared that way. The takeover path writes
  `{ detachedSince: undefined }` when a viewer attaches again.
- Your ORM can lose this difference. For example, Drizzle's `.set()` drops
  columns whose value is `undefined`.
- If you get it wrong, nothing throws. The run looks detached forever.

That is why the four sandbox branches in `update` check key presence
(`'field' in patch`), not `!== undefined`. Index `runs(status, detached_since)`
if you plan to sweep with `listReclaimable`. See
[Build a sandbox adapter](./build-a-sandbox-adapter#the-four-run-fields).

### Subagent fields

A subagent child run stores three fields: `parentRunId`, `subagentRunId`, and
`name`.

- The first `createOrResume` writes them. A second call for the same `runId`
  returns the stored row.
- `listByParentRun` returns the children of a parent, oldest first.
  `reconstructChat` uses that list to rebuild the subagent cards.
- Index `runs(parent_run_id, started_at)` for that query.

Subagent support is optional. A store without `listByParentRun` does not need
these three fields. The conformance suite then skips the subagent checks, with
no `skipMethods` entry.

### Synchronous drivers

The store methods are `async`. `node:sqlite` is a synchronous driver, but it
needs no `Promise.resolve` wrapper. `async` turns the returned value into a
promise, and a method that returns nothing resolves to `void`. On an async
driver, `await` the query.

### The paging hint

The message store above ignores `limit` and `before` and returns the full array.
That is valid. `reconstructChat` slices a full array after it converts it to UI
messages.

### Next

- [Build a generation adapter](./build-your-own-generation-adapter): generation
  runs, artifacts, and blobs, for media generation.
- [Migrations](./migrations): who owns the schema, and when to apply changes.
