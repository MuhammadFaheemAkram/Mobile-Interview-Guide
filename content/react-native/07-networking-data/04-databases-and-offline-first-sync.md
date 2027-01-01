---
title: Databases & Offline-First Sync
summary: Choosing and using an on-device database in React Native (expo-sqlite, op-sqlite, Drizzle, WatermelonDB, and why not Realm any more), and designing offline-first sync with an outbox, change cursors, conflict resolution and background triggers.
level: senior
tags: [react-native, sqlite, expo-sqlite, op-sqlite, drizzle, watermelondb, realm, offline-first, sync, conflict-resolution]
checked: 2026-12-23
---

## Overview

Some apps must work without a network: a field technician in a basement, a driver in a tunnel, a note-taking app on a plane, a point-of-sale app when the shop's Wi-Fi drops. Others simply want to feel instant: open the app and the last data is there before any request finishes. Both need a real database on the device and a way to keep it in sync with the server.

This is a favourite senior topic because it has no single right answer. Interviewers want to see that you can pick a storage engine for a reason, design the local schema and migrations, make the local database the source of truth for the UI, queue writes reliably, pull changes efficiently, resolve conflicts deliberately, and explain what happens in every failure case: the app killed mid-sync, the same record edited on two devices, a deleted record that comes back, a schema change between app versions.

Key-value storage and secure storage are covered in the storage topic. Server-cache persistence for online-first apps (TanStack Query) is covered in the TanStack Query and server state topic. Background execution APIs are covered in the offloading work and background tasks topic. A full case study is the offline-first field service app in the system design section.

> [!NOTE]
> **Coming from Flutter or iOS:** expo-sqlite and op-sqlite are the counterparts of `sqflite` or `drift` in Flutter and of GRDB or raw SQLite on iOS; Drizzle feels close to drift (typed schema, generated migrations, reactive queries). WatermelonDB is conceptually like Core Data with lazy faulting and observed queries. The sync patterns (outbox, change tokens, tombstones) are exactly what you would build with Core Data or SwiftData plus a custom sync, or what CloudKit's change tokens do for you.

## How it works under the hood

### When you need a database rather than a key-value store

- You **query**: filter, sort, search, join, aggregate.
- You need **partial reads**: show 30 of 20,000 messages without loading the rest into JavaScript.
- You need **transactions**: apply a batch of server changes atomically, or write a record and its outbox entry together.
- The data **grows** without a clear bound.

SQLite gives you all of this in a single file, with decades of reliability, indexes, full-text search (FTS5) and write-ahead logging. Almost every serious React Native option is SQLite underneath.

### The options in 2026

| Option | What it is | Strengths | Watch out for |
| --- | --- | --- | --- |
| **expo-sqlite** | Expo's SQLite module, works in bare apps too | Async and sync APIs, `SQLiteProvider` with an `onInit` migration hook, change listeners, prepared statements, SQLCipher option, sqlite-vec and other extensions, a session extension for changesets, a key-value store, web support through WebAssembly | Each query result is materialised as JavaScript objects; sync APIs block the JS thread |
| **op-sqlite** | A JSI SQLite library focused on raw speed | Very fast, SQLCipher or libsql as build targets, reactive queries, sqlite-vec, FTS5, cr-sqlite, a built-in key-value store | Bare or development builds; you own more of the plumbing |
| **Drizzle ORM** | A TypeScript ORM with drivers for expo-sqlite and op-sqlite | Typed schema as code, `drizzle-kit` generated migrations, typed queries, `useLiveQuery` with expo-sqlite | An abstraction to learn; complex SQL sometimes easier raw |
| **WatermelonDB** | Lazy, observable models over SQLite (with a JSI adapter) plus a built-in sync protocol | Designed for tens of thousands of records, lazy loading, observable queries, `synchronize()` with pull and push | Slower release cadence (0.28 in April 2025); verify New Architecture and Expo compatibility for your React Native version before adopting |
| **Realm** | MongoDB's object database | Was popular, with Device Sync | MongoDB deprecated the Atlas Device SDKs and Device Sync in September 2024; they reached end of life on 30 September 2025. The on-device database continues only as a community open-source project. Do not start new projects on it |
| **Sync engines** (PowerSync, ElectricSQL, Legend-State sync, TinyBase, RxDB, Instant, Jazz, Turso) | A local database plus a managed sync protocol | Sync, conflict handling and live queries out of the box | Vendor and backend coupling; check how conflicts and permissions work |

> [!SENIOR]
> The decision is less about benchmarks and more about who owns sync. If the backend team can expose a change feed and a write endpoint with idempotency, a plain SQLite layer (expo-sqlite or op-sqlite, often with Drizzle) plus a hand-written outbox is transparent and cheap to run. If the team wants sync as a product (partial replication, permissions, live updates across devices), a sync engine such as PowerSync can save months, at the price of coupling the backend to its model. For Realm users, the migration plan (to SQLite plus a sync engine or custom sync) should already be under way.

### Where queries run and what they cost

```mermaid
sequenceDiagram
  participant UI as Component on JS thread
  participant M as SQLite module
  participant W as Native worker thread
  participant DB as SQLite file
  UI->>M: getAllAsync with SQL and params
  M->>W: run statement off the JS thread
  W->>DB: read pages, use indexes
  DB-->>W: rows
  W-->>M: convert rows for JS
  M-->>UI: promise resolves with objects
```

- **Async APIs** (expo-sqlite's `*Async` methods, op-sqlite's `execute`) run the statement on a native thread and resolve a promise; the JS thread is free while SQLite works.
- **Sync APIs** (`getAllSync`, `runSync`, op-sqlite's sync variants) block the JS thread until the result is ready. Fine for a tiny read during startup, harmful for anything that scans a table.
- **Materialising rows** into JavaScript objects happens on the JS side and costs time proportional to rows and columns. Selecting 20,000 rows "to filter in JavaScript" is the most common performance mistake: filter, sort and limit in SQL, and select only the columns you render.
- **Indexes** decide whether a query reads ten pages or the whole table. Use `EXPLAIN QUERY PLAN` on slow queries.
- **WAL mode** (`PRAGMA journal_mode = WAL`) lets readers continue while a writer writes, which matters when sync writes in the background while the UI reads.

### Schema migrations

The database file outlives every app version. Each release that changes the schema needs a migration, and a user can jump from version 1.2 to 3.0 in one update, so migrations must run in sequence.

- Track the version in SQLite itself with `PRAGMA user_version`, or let Drizzle's migrator track applied migrations in a table.
- Run migrations **before** any screen queries the database (expo-sqlite's `SQLiteProvider` `onInit`, or Drizzle's `useMigrations` gating the UI).
- Each migration runs in a transaction, so a crash in the middle leaves the previous version intact.
- Prefer additive changes (new tables, new nullable columns). SQLite's `ALTER TABLE` is limited, so bigger changes use the "create new table, copy, drop, rename" pattern.
- Remember the server: if old app versions sync with the same backend, the sync payload must stay compatible with them too.

### Offline-first architecture

In an **online-first** app the server is the source of truth and the UI shows the latest response (perhaps from a cache). In an **offline-first** app the **local database is the source of truth for the UI**; the network is a background process that moves changes in both directions.

```mermaid
flowchart LR
  UI["Screens"] -->|"read and observe"| DB["Local SQLite"]
  UI -->|"user action"| W["Local write plus outbox entry in one transaction"]
  W --> DB
  S["Sync engine"] -->|"push outbox in order"| API["Server API"]
  API -->|"changes since cursor"| S
  S -->|"apply in one transaction"| DB
  T["Triggers: start, foreground, network back, after writes, push"] --> S
```

The principles:

1. **Reads come only from the database.** Screens observe queries (live queries, change listeners, or a store invalidated after writes). They never wait for the network to show something.
2. **Writes go to the database first**, together with an **outbox** entry describing the change, in the same transaction. The UI updates instantly from the database; the user never waits.
3. **Push** sends outbox entries to the server in order, with idempotency, and removes each when acknowledged.
4. **Pull** asks the server for changes since the last **cursor** and applies them in one transaction, including deletions.
5. **Conflicts** are resolved by a rule decided per entity, not by accident.

### Identity: generate IDs on the client

Records created offline need an ID before the server sees them. Use client-generated UUIDs (UUIDv7 is time-ordered, which keeps B-tree indexes compact) rather than server auto-increment IDs. Otherwise every local reference (a task's `jobId`, a photo's `taskId`) must be rewritten when the server assigns the real ID, which is a classic source of bugs. If the backend insists on its own IDs, keep both (`localId` and `serverId`) and map them in the sync layer.

### The outbox (write path)

An outbox table holds pending operations: an ID, the entity and record IDs, the operation (`create`, `update`, `delete`, or a domain command such as `completeJob`), the payload, an idempotency key, the attempt count and the last error.

- **Atomic with the local write**: if the app crashes after updating the record but before queueing the outbox entry, the change would never reach the server. One transaction prevents that.
- **Ordered**: process in creation order (an auto-increment column, not the device clock), at least per record, because "create task" must reach the server before "update task". Entries behind a failed one of the same record wait too.
- **Idempotent**: the server deduplicates by the idempotency key, so retrying after a timeout cannot apply the change twice.
- **Retry with backoff** on transient failures; on a permanent rejection (validation error, permission denied), mark the entry failed, stop retrying it, and surface it to the user, rather than blocking the queue forever or silently dropping it.
- **Coalescing** is optional: ten edits to the same field while offline can be merged into one, but only entries that were never sent, and only if the server API is state-based (`PATCH` with the final value), not command-based. An entry that may have reached the server keeps its body and key unchanged.
- **Single runner**: only one sync process at a time, or two runners send the same entry concurrently.

Commands versus state: sending "set quantity to 7" (state) is simple but loses intent when two devices edit; sending "decrement stock by 2" (command or operation) merges naturally on the server. Choose per entity.

### Pulling changes (read path)

The server needs a way to answer "what changed since X":

- A **change cursor**: a monotonically increasing value per change (a sequence number from a change log table, or a database log position). The client stores the last cursor and asks for changes after it. This is the most robust option.
- **`updated_at` timestamps** are simpler but fragile: clock precision, transactions committing out of timestamp order, and equal timestamps can skip records. If you use them, use the server's commit time, overlap the window slightly, and make applying idempotent.
- **Deletions** need **tombstones**: a deleted record must appear in the change feed as "deleted", otherwise clients that missed the delete keep the record forever. Tombstones can be purged after a retention period; a client whose cursor is older than that must do a full resync.
- **Paging**: return changes in pages (by cursor), and apply each page in one transaction before saving the new cursor, so a crash never saves a cursor for changes that were not applied.
- **Scope**: sync only what the user needs (their jobs for the next week, not the whole company), defined by the server based on permissions.

### Conflict resolution

A conflict happens when the same record changed locally and on the server since the last sync. Options, from simplest:

| Strategy | How | Good for | Risk |
| --- | --- | --- | --- |
| Server wins | Discard the local change when the server version is newer, tell the user | Reference data, admin-controlled records | Users lose work |
| Last writer wins (LWW) | Compare timestamps, keep the latest | Settings, simple notes | Device clocks lie: use server-assigned versions or hybrid logical clocks, not `Date.now()` |
| Optimistic concurrency | Each record has a `version`; the client sends the version it edited; the server rejects with 409 if it changed; the client rebases or asks the user | Business records where silent overwrite is unacceptable | Needs a resolution UI or rule |
| Field-level merge | Merge per field: different fields edited on each side both survive | Forms with many independent fields | Fields that must change together |
| Operations or commands | Send intents (`addItem`, `incrementBy`), the server applies them in order | Counters, inventory, lists | Needs domain-aware server logic |
| CRDTs | Data types that merge deterministically without coordination (Yjs, Automerge) | Collaborative text and documents | Complexity, metadata growth |

The senior answer chooses per entity and states the user-visible behaviour: "If two technicians edit the same job's notes, both edits are kept as separate notes; if they both change the status, the server's state machine decides and the losing device shows a banner."

### Sync triggers and background sync

Sync runs:

- On app start (after migrations) and on **foreground** (`AppState` becoming `active`).
- When **connectivity returns** (NetInfo).
- Shortly after **local writes** (debounced by a second or two, to batch edits).
- When a **silent push** says "there are changes for you" (best effort; iOS throttles these).
- In the **background** through `expo-background-task` (which uses `BGTaskScheduler` on iOS and WorkManager on Android). The OS decides when it runs, often rarely and only on good conditions. Treat it as a bonus, never as the mechanism the product relies on.

Because sync can be triggered from many places at once, the sync runner must be single-flight: a trigger during a running sync schedules one follow-up run rather than starting a second concurrent one.

### UX for offline-first

Users need to trust the app: show a subtle "offline" indicator, mark records that are pending upload, show failed items with a reason and a retry, never block typing on the network, and give a "last synced" time. Make destructive actions safe offline (soft delete locally, then sync the tombstone).

## Code examples

### Opening the database and running migrations with expo-sqlite

```tsx
// db/DatabaseProvider.tsx
import { SQLiteProvider, type SQLiteDatabase } from 'expo-sqlite';
import type { PropsWithChildren } from 'react';

const DATABASE_VERSION = 3;

async function migrateDbIfNeeded(db: SQLiteDatabase) {
  // WAL lets the UI read while sync writes. Foreign keys are off by default in SQLite and set per connection:
  // withExclusiveTransactionAsync opens its own connection, so they are not enforced inside it.
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let version = row?.user_version ?? 0;
  if (version >= DATABASE_VERSION) return;

  if (version === 0) {
    await db.withExclusiveTransactionAsync(async (txn) => {
      await txn.execAsync(`
        CREATE TABLE jobs (
          id TEXT PRIMARY KEY NOT NULL,           -- client-generated UUID
          title TEXT NOT NULL,
          status TEXT NOT NULL,
          notes TEXT,
          version INTEGER NOT NULL DEFAULT 0,     -- server version for optimistic concurrency
          updated_at INTEGER NOT NULL,
          deleted INTEGER NOT NULL DEFAULT 0      -- soft delete until the server confirms
        );
        CREATE INDEX idx_jobs_status ON jobs(status, updated_at);
        PRAGMA user_version = 1;                  -- same transaction: a crash never repeats a finished step
      `);
    });
    version = 1;
  }
  if (version === 1) {
    await db.withExclusiveTransactionAsync(async (txn) => {
      await txn.execAsync(`
        CREATE TABLE outbox (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,  -- queue order; the device clock can jump back
          id TEXT NOT NULL UNIQUE,                -- idempotency key
          entity TEXT NOT NULL,
          record_id TEXT NOT NULL,
          op TEXT NOT NULL,                       -- create | update | delete | command name
          payload TEXT NOT NULL,                  -- JSON
          base_version INTEGER,                   -- version the user edited, for conflict checks
          created_at INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'pending', -- pending | failed
          last_error TEXT
        );
        CREATE INDEX idx_outbox_pending ON outbox(status, seq);
        CREATE INDEX idx_outbox_record ON outbox(entity, record_id);
        PRAGMA user_version = 2;
      `);
    });
    version = 2;
  }
  if (version === 2) {
    await db.withExclusiveTransactionAsync(async (txn) => {
      await txn.execAsync(`
        CREATE TABLE sync_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
        PRAGMA user_version = 3;
      `);
    });
    version = 3;
  }
}

export function DatabaseProvider({ children }: PropsWithChildren) {
  // Children render only after onInit (the migrations) has finished.
  return (
    <SQLiteProvider databaseName="app.db" onInit={migrateDbIfNeeded} options={{ enableChangeListener: true }}>
      {children}
    </SQLiteProvider>
  );
}
```

### A repository that writes the record and the outbox entry atomically

```typescript
// db/jobsRepository.ts
import type { SQLiteDatabase } from 'expo-sqlite';
import { randomUUID } from 'expo-crypto';

export type Job = { id: string; title: string; status: string; notes: string | null; version: number; updated_at: number };

let lastWrite: Promise<unknown> = Promise.resolve();

/**
 * Every write in the app goes through here, one after another. Each exclusive transaction has its own
 * connection, and a second writer would fail at once with "database is locked".
 */
export function writeTransaction(db: SQLiteDatabase, task: (txn: SQLiteDatabase) => Promise<void>): Promise<void> {
  const run = lastWrite.then(() => db.withExclusiveTransactionAsync(task));
  lastWrite = run.catch(() => undefined);        // a failed write must not block the next one
  return run;
}

export function createJobsRepository(db: SQLiteDatabase) {
  return {
    listByStatus(status: string, limit = 50) {
      // Filter, sort and limit in SQL; select only what the list renders.
      return db.getAllAsync<Pick<Job, 'id' | 'title' | 'status' | 'updated_at'>>(
        'SELECT id, title, status, updated_at FROM jobs WHERE status = ? AND deleted = 0 ORDER BY updated_at DESC LIMIT ?',
        status,
        limit,
      );
    },

    async updateNotes(jobId: string, notes: string) {
      const now = Date.now();
      // Exclusive transaction: only statements on `txn` are part of it.
      await writeTransaction(db, async (txn) => {
        const job = await txn.getFirstAsync<Pick<Job, 'version'>>('SELECT version FROM jobs WHERE id = ?', jobId);
        if (!job) throw new Error(`Job ${jobId} not found`);
        await txn.runAsync('UPDATE jobs SET notes = ?, updated_at = ? WHERE id = ?', notes, now, jobId);
        await txn.runAsync(
          `INSERT INTO outbox (id, entity, record_id, op, payload, base_version, created_at)
           VALUES (?, 'job', ?, 'update', ?, ?, ?)`,
          randomUUID(),                          // doubles as the idempotency key
          jobId,
          JSON.stringify({ notes }),
          job.version,
          now,
        );
      });
    },
  };
}
```

Note the two transaction APIs in expo-sqlite: `withTransactionAsync` is not exclusive, so other async queries issued elsewhere during it can become part of the transaction; `withExclusiveTransactionAsync` runs on its own connection and includes only the statements you run on the `txn` object, while other writers fail with `database is locked` until it commits. For sync and outbox writes, use the exclusive form behind a small queue like `writeTransaction` above. (It is not supported on web.)

### Observing data in the UI

```tsx
// features/jobs/OpenJobsList.tsx
import { useEffect, useState } from 'react';
import { FlatList, Text } from 'react-native';
import { addDatabaseChangeListener, useSQLiteContext } from 'expo-sqlite';
import { createJobsRepository } from '../../db/jobsRepository';

export function OpenJobsList() {
  const db = useSQLiteContext();
  const [jobs, setJobs] = useState<{ id: string; title: string }[]>([]);

  useEffect(() => {
    let active = true;
    let latest = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const load = async () => {
      const id = ++latest;
      try {
        const rows = await createJobsRepository(db).listByStatus('open');
        if (active && id === latest) setJobs(rows);      // an older, slower read must not win
      } catch (e) {
        console.error('Loading jobs failed', e);
      }
    };

    void load();
    // Requires enableChangeListener: true. Events fire once per row and before the transaction commits,
    // so wait until they stop, then read once.
    const subscription = addDatabaseChangeListener((change) => {
      if (change.tableName !== 'jobs') return;
      clearTimeout(timer);
      timer = setTimeout(load, 100);
    });
    return () => {
      active = false;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [db]);

  return <FlatList data={jobs} keyExtractor={(j) => j.id} renderItem={({ item }) => <Text>{item.title}</Text>} />;
}
```

Without the debounce, a sync that writes 500 rows would reload 500 times, and the last reload could still read the data from before the commit. Drizzle's `useLiveQuery`, below, saves the boilerplate, but it re-runs per change event without a debounce and watches only the query's main table, not joined ones. Because those events come before the commit, its list stays on the old rows after a write through `writeTransaction`, until the next change. For such tables, keep the debounced listener.

### The same with Drizzle: typed schema, generated migrations, live queries

```typescript
// db/schema.ts
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    status: text('status', { enum: ['open', 'in_progress', 'done'] }).notNull(),
    notes: text('notes'),
    version: integer('version').notNull().default(0),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [index('idx_jobs_status').on(table.status, table.updatedAt)],
);
```

```typescript
// drizzle.config.ts: `npx drizzle-kit generate` writes SQL migrations and a migrations.js bundle
import type { Config } from 'drizzle-kit';

export default {
  schema: './db/schema.ts',
  out: './drizzle',
  dialect: 'sqlite',
  driver: 'expo',
} satisfies Config;
```

```tsx
// app/_layout.tsx
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { useMigrations } from 'drizzle-orm/expo-sqlite/migrator';
import { openDatabaseSync } from 'expo-sqlite';
import { Text } from 'react-native';
import migrations from '../drizzle/migrations';
import * as schema from '../db/schema';
import { AppNavigator } from '../navigation/AppNavigator';

const expoDb = openDatabaseSync('app.db', { enableChangeListener: true });  // needed for live queries
export const db = drizzle(expoDb, { schema });

export default function RootLayout() {
  const { success, error } = useMigrations(db, migrations);
  if (error) return <Text>Database migration failed: {error.message}</Text>;
  if (!success) return null;            // keep the splash screen up while migrating
  return <AppNavigator />;
}
```

```tsx
// features/jobs/OpenJobsLive.tsx
import { and, desc, eq } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { FlatList, Text } from 'react-native';
import { db } from '../../app/_layout';
import { jobs } from '../../db/schema';

export function OpenJobsLive() {
  // Re-runs on every change event of the jobs table; fully typed rows. After an exclusive transaction
  // it can still show the rows from before the commit.
  const { data } = useLiveQuery(
    db.select({ id: jobs.id, title: jobs.title })
      .from(jobs)
      .where(and(eq(jobs.status, 'open'), eq(jobs.deleted, false)))
      .orderBy(desc(jobs.updatedAt))
      .limit(50),
  );
  return <FlatList data={data} keyExtractor={(j) => j.id} renderItem={({ item }) => <Text>{item.title}</Text>} />;
}
```

Drizzle's migrations need Metro and Babel to load the generated `.sql` files (the Drizzle docs describe adding `sql` to Metro's source extensions and a Babel inline-import plugin). In a real app I would export `db` from a `db/` module rather than from a layout file.

### The outbox processor (push)

```typescript
// sync/pushOutbox.ts
import type { SQLiteDatabase } from 'expo-sqlite';
import { apiClient } from '../api';
import { ApiException } from '../api/errors';
import { writeTransaction } from '../db/jobsRepository';
import { z } from 'zod';

type OutboxRow = {
  id: string; entity: string; record_id: string; op: string;
  payload: string; base_version: number | null; attempts: number;
};

const AckSchema = z.object({ id: z.string(), version: z.number().int() });

// Oldest first. Entries behind a failed one of the same record wait until the failure is resolved.
const NEXT_ENTRY = `
  SELECT * FROM outbox AS o
  WHERE o.status = 'pending' AND NOT EXISTS (
    SELECT 1 FROM outbox AS f
    WHERE f.entity = o.entity AND f.record_id = o.record_id AND f.status = 'failed')
  ORDER BY o.seq LIMIT 1`;

export async function pushOutbox(db: SQLiteDatabase): Promise<'done' | 'retry-later'> {
  for (;;) {
    // Ordering is preserved because we stop on the first transient failure.
    const entry = await db.getFirstAsync<OutboxRow>(NEXT_ENTRY);
    if (!entry) return 'done';

    try {
      const ack = await apiClient.send(`/v1/sync/${entry.entity}/${entry.record_id}`, {
        method: 'POST',
        body: { op: entry.op, payload: JSON.parse(entry.payload), baseVersion: entry.base_version },
        idempotencyKey: entry.id,               // server deduplicates retries
        schema: AckSchema,
      });

      await writeTransaction(db, async (txn) => {
        await txn.runAsync('DELETE FROM outbox WHERE id = ?', entry.id);
        // Adopt the server's version, also for edits queued after this one: they were made on top of it.
        await txn.runAsync('UPDATE jobs SET version = ? WHERE id = ?', ack.version, entry.record_id);
        await txn.runAsync(
          "UPDATE outbox SET base_version = ? WHERE entity = ? AND record_id = ? AND status = 'pending'",
          ack.version, entry.entity, entry.record_id,
        );
      });
    } catch (e) {
      const err = e instanceof ApiException ? e.error : null;
      if (entry.op === 'delete' && err?.kind === 'http' && err.status === 404) {
        await writeTransaction(db, async (txn) => {      // already gone on the server: done
          await txn.runAsync('DELETE FROM outbox WHERE id = ?', entry.id);
          await txn.runAsync('DELETE FROM jobs WHERE id = ? AND deleted = 1', entry.record_id);
        });
        continue;
      }
      const permanent =
        err?.kind === 'decoding' ||
        (err?.kind === 'http' && err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status));

      // A permanent failure stays visible for the user; 409 means a conflict to resolve, not to retry forever.
      await writeTransaction(db, async (txn) => {
        await txn.runAsync(
          'UPDATE outbox SET status = ?, attempts = attempts + 1, last_error = ? WHERE id = ?',
          permanent ? 'failed' : 'pending',
          err ? JSON.stringify(err) : String(e),
          entry.id,
        );
      });
      if (permanent) continue;                  // other records can still sync
      return 'retry-later';                     // network or server trouble: stop and back off
    }
  }
}
```

Stopping at the first transient failure keeps ordering simple. A refinement for large queues processes records independently (ordering only per `record_id`) so one stuck record does not block unrelated ones, and batches several entries per request.

### Pulling changes with a cursor (pull)

```typescript
// sync/pullChanges.ts
import type { SQLiteDatabase } from 'expo-sqlite';
import { z } from 'zod';
import { apiClient } from '../api';
import { writeTransaction } from '../db/jobsRepository';

const ChangeSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('upsert'),
    job: z.object({ id: z.string(), title: z.string(), status: z.string(), notes: z.string().nullable(), version: z.number(), updatedAt: z.number() }),
  }),
  z.object({ type: z.literal('delete'), id: z.string() }),     // tombstone
]);
const PageSchema = z.object({ changes: z.array(ChangeSchema), nextCursor: z.string(), hasMore: z.boolean() });

export async function pullChanges(db: SQLiteDatabase) {
  let cursor = (await db.getFirstAsync<{ value: string }>("SELECT value FROM sync_state WHERE key = 'jobs.cursor'"))?.value ?? '0';

  for (;;) {
    const page = await apiClient.send('/v1/sync/jobs', { query: { after: cursor, limit: 500 }, schema: PageSchema });

    // Apply the page and save its cursor in ONE transaction: a crash can never skip changes.
    await writeTransaction(db, async (txn) => {
      const queuedIds = new Set(
        (await txn.getAllAsync<{ record_id: string }>(
          "SELECT DISTINCT record_id FROM outbox WHERE entity = 'job'",
        )).map((r) => r.record_id),
      );

      for (const change of page.changes) {
        // Local edits not yet accepted (pending or failed): keep them, and keep their old base version.
        // If the server's record changed, the push is rejected with 409 and the conflict step loads the server's
        // record; discarding a failed edit must reload it too.
        if (queuedIds.has(change.type === 'delete' ? change.id : change.job.id)) continue;
        if (change.type === 'delete') {
          await txn.runAsync('DELETE FROM jobs WHERE id = ?', change.id);
          continue;
        }
        const j = change.job;
        await txn.runAsync(
          `INSERT INTO jobs (id, title, status, notes, version, updated_at, deleted)
           VALUES (?, ?, ?, ?, ?, ?, 0)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title, status = excluded.status, notes = excluded.notes,
             version = excluded.version, updated_at = excluded.updated_at, deleted = 0
           WHERE excluded.version >= jobs.version`,      // idempotent: never goes backwards
          j.id, j.title, j.status, j.notes, j.version, j.updatedAt,
        );
      }
      await txn.runAsync(
        "INSERT INTO sync_state (key, value) VALUES ('jobs.cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        page.nextCursor,
      );
    });

    cursor = page.nextCursor;
    if (!page.hasMore) return;
  }
}
```

The `WHERE excluded.version >= jobs.version` clause on the upsert makes applying a page idempotent and protects against an older change overwriting a newer one if pages are ever replayed.

### A single-flight sync scheduler

```typescript
// sync/syncEngine.ts
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import type { SQLiteDatabase } from 'expo-sqlite';
import { pushOutbox } from './pushOutbox';
import { pullChanges } from './pullChanges';

export function createSyncEngine(db: SQLiteDatabase) {
  let running: Promise<void> | null = null;
  let rerunRequested = false;
  let stopped = false;
  let backoffMs = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  async function runOnce() {
    // Push first so the server sees local intent before we pull its view.
    const pushResult = await pushOutbox(db);
    await pullChanges(db);
    if (pushResult === 'retry-later') throw new Error('push incomplete');
  }

  function sync(): Promise<void> {
    if (running) {
      rerunRequested = true;                    // coalesce triggers into one follow-up run
      return running;
    }
    running = (async () => {
      try {
        do {
          rerunRequested = false;
          await runOnce();
        } while (rerunRequested && !stopped);
        backoffMs = 0;
      } catch {
        if (stopped) return;
        backoffMs = Math.min(60_000, backoffMs ? backoffMs * 2 : 2_000);
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => void sync(), backoffMs * (0.5 + Math.random() / 2));
      } finally {
        running = null;
      }
    })();
    return running;
  }

  /** Call after local writes: batches a burst of edits into one sync. */
  function syncSoon() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void sync(), 1_500);
  }

  function start() {
    const appState = AppState.addEventListener('change', (s) => { if (s === 'active') void sync(); });
    const net = NetInfo.addEventListener((n) => { if (n.isConnected) void sync(); });
    stopped = false;
    void sync();
    return () => {
      stopped = true;                           // a run that is still going must not schedule a retry
      appState.remove();
      net();
      if (retryTimer) clearTimeout(retryTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }

  return { sync, syncSoon, start };
}
```

### Handling a conflict with optimistic concurrency

```typescript
// sync/resolveConflict.ts
import type { SQLiteDatabase } from 'expo-sqlite';
import { randomUUID } from 'expo-crypto';
import { writeTransaction } from '../db/jobsRepository';

type ServerJob = { id: string; notes: string | null; status: string; version: number };

/**
 * Policy for jobs: status is server-authoritative; notes are merged by keeping both texts.
 * Called for a job whose outbox entry failed with a 409, after fetching the current server record.
 */
export async function resolveJobConflict(db: SQLiteDatabase, server: ServerJob) {
  await writeTransaction(db, async (txn) => {
    // Every queued edit of this job, also those made after the rejected one: later values win.
    const entries = await txn.getAllAsync<{ payload: string }>(
      "SELECT payload FROM outbox WHERE entity = 'job' AND record_id = ? AND op = 'update' ORDER BY seq",
      server.id,
    );
    if (entries.length === 0) return;
    const local = Object.assign({}, ...entries.map((e) => JSON.parse(e.payload))) as { notes?: string };

    const mergedNotes =
      local.notes !== undefined && local.notes !== server.notes
        ? [server.notes, `Offline edit: ${local.notes}`].filter(Boolean).join('\n\n')
        : server.notes;

    await txn.runAsync('UPDATE jobs SET status = ?, notes = ?, version = ? WHERE id = ?', server.status, mergedNotes, server.version, server.id);
    // Replace the queued edits by one new entry against the new base version.
    await txn.runAsync("DELETE FROM outbox WHERE entity = 'job' AND record_id = ? AND op = 'update'", server.id);
    await txn.runAsync(
      `INSERT INTO outbox (id, entity, record_id, op, payload, base_version, created_at)
       VALUES (?, 'job', ?, 'update', ?, ?, ?)`,
      randomUUID(),
      server.id,
      JSON.stringify({ ...local, notes: mergedNotes }),
      server.version,
      Date.now(),
    );
  });
}
```

The merged entry gets a new idempotency key because its body is new: under the old key the server could answer with the stored 409, or reject the key because the body differs.

### WatermelonDB's built-in sync protocol

```typescript
// sync/watermelonSync.ts
import { synchronize } from '@nozbe/watermelondb/sync';
import type { Database } from '@nozbe/watermelondb';
import { apiClient } from '../api';
import { z } from 'zod';

const PullSchema = z.object({ changes: z.record(z.string(), z.any()), timestamp: z.number() });
const Ok = z.object({ ok: z.literal(true) });

export function syncWatermelon(database: Database) {
  return synchronize({
    database,
    // Server returns { changes: { table: { created, updated, deleted } }, timestamp }.
    pullChanges: async ({ lastPulledAt, schemaVersion, migration }) =>
      apiClient.send('/v1/watermelon/pull', {
        method: 'POST',
        body: { lastPulledAt, schemaVersion, migration },
        schema: PullSchema,
      }),
    // Local changes since the last sync, in the same shape.
    pushChanges: async ({ changes, lastPulledAt }) => {
      await apiClient.send('/v1/watermelon/push', { method: 'POST', body: { changes, lastPulledAt }, schema: Ok });
    },
  });
}
```

WatermelonDB tracks local changes per record for you (its own outbox) and expects the server to implement the pull and push endpoints in this shape, including rejecting a push if the server has changes newer than `lastPulledAt`.

### op-sqlite for a hot path

```typescript
// db/opDb.ts
import { open } from '@op-engineering/op-sqlite';

// FTS5 is off by default: set "op-sqlite": { "fts5": true } in package.json, then rebuild the app.
const db = open({ name: 'search.db' });

export async function searchProducts(term: string) {
  // FTS5 virtual table, filtered and limited in SQL; runs off the JS thread.
  const result = await db.execute(
    'SELECT rowid, name, price FROM products_fts WHERE products_fts MATCH ? ORDER BY rank LIMIT 30',
    [`"${term.replace(/"/g, '""')}"*`],       // quoted: user input must not be read as FTS5 syntax
  );
  return result.rows;
}
```

## Pitfalls and interview traps

> [!TRAP]
> "We will start a new offline app on Realm with Device Sync." MongoDB deprecated the Atlas Device SDKs and Device Sync in September 2024, and they reached end of life on 30 September 2025. The local database lives on only as a community project. For new work choose SQLite-based storage with custom sync or a maintained sync engine, and have a migration plan for existing Realm apps.

> [!TRAP]
> Writing the record and the outbox entry in separate transactions (or the outbox in AsyncStorage). A crash between the two either loses the change or uploads a change that was never saved locally. One transaction, same database.

> [!WARNING]
> Saving the pull cursor before applying the changes, or outside the transaction. If the app is killed in between, the next sync starts after changes that were never applied, and those records are silently stale forever.

> [!TRAP]
> "Deleted on the server, so it disappears." Without tombstones in the change feed, a client that was offline during the delete never learns about it, and may even push the record back. Deletions must be first-class changes, and tombstone retention must be longer than your longest expected offline period, with a full resync fallback.

> [!TRAP]
> Last-writer-wins using the device clock. Phone clocks are often wrong by minutes or hours, and users change them. Order changes with server-assigned versions or sequence numbers, or hybrid logical clocks, never raw `Date.now()` from two different devices.

> [!WARNING]
> Loading whole tables into JavaScript and filtering with `Array.filter`. Materialising thousands of rows costs the JS thread and memory. Filter, sort, paginate and aggregate in SQL, add indexes, and select only rendered columns.

> [!TRAP]
> Relying on background sync. `expo-background-task` and the underlying OS schedulers decide when (and whether) to run you, and force-quitting an app on iOS stops background tasks. The product must work with sync on foreground and on connectivity changes; background runs are a bonus.

> [!WARNING]
> Server-generated IDs for offline-created records. Every reference must be rewritten when the server assigns the ID, and a retry after a timeout can create duplicates. Generate UUIDs on the client and send an idempotency key.

> [!TRAP]
> Treating a validation rejection like a network error. Retrying a 422 forever blocks the queue and drains battery. Separate transient from permanent failures, park permanent ones as failed with a visible reason, and keep syncing everything else.

## Interview questions

### Q1. When does a React Native app need a real database instead of MMKV or AsyncStorage?

When the app queries the data rather than reading values whole: filtering, sorting, searching, joining, paging through thousands of records, or aggregating. Also when writes must be atomic across several records (apply a sync page, write a record and its outbox entry together), and when data grows without a clear bound.

A key-value store loads a value in full and has no indexes, so "the 30 most recent open jobs" means deserialising everything and filtering in JavaScript on the JS thread. SQLite answers it from an index and returns 30 rows. As a rule: settings and small flags in MMKV; anything that is a collection users browse, or that participates in sync, in SQLite.

### Q2. Compare expo-sqlite, op-sqlite, WatermelonDB and Drizzle.

They sit at different layers. expo-sqlite and op-sqlite are SQLite drivers. expo-sqlite is Expo's module: async and sync APIs, `SQLiteProvider` with an `onInit` migration hook, change listeners, prepared statements, SQLCipher through a config option, extensions such as sqlite-vec, a session extension for changesets, a key-value store and web support; it is the default choice in Expo apps. op-sqlite is a JSI library optimised for raw speed, with build variants for SQLCipher and libsql, reactive queries and many extensions; I choose it for heavy local workloads such as search over large catalogues.

Drizzle is an ORM on top of either driver: a typed schema in TypeScript, generated migrations with `drizzle-kit`, typed queries, and `useLiveQuery` with expo-sqlite. It removes a class of bugs (typos in SQL, wrong row types) without hiding SQL.

WatermelonDB is a higher-level reactive database: lazy model objects, observable queries, and a built-in sync protocol with pull and push functions. It was designed for very large datasets with lazy loading. Its release cadence has slowed (0.28 in April 2025), so I would verify compatibility with the current New Architecture-only React Native before adopting it in a new project.

### Q3. What is the status of Realm, and what would you do with an existing Realm app?

MongoDB deprecated the Atlas Device SDKs, including Realm's React Native SDK, and Atlas Device Sync in September 2024. They reached end of life on 30 September 2025, and the related App Services features (Device Sync, Realm authentication) are gone. The on-device database continues only as a community open-source project, without Device Sync.

For an existing app I would plan a migration rather than wait: choose the target (SQLite with Drizzle and a custom sync, or a sync engine such as PowerSync), build a repository layer so screens stop depending on Realm objects directly, write a one-time data migration that reads the Realm file and writes SQLite on first launch of the new version, ship both for a release with metrics, and then remove Realm. If the app used Device Sync, the backend part (change feeds, conflict rules, permissions) is the larger project and should start first.

### Q4. Explain what "offline-first" means architecturally.

The local database is the source of truth for the UI. Screens read and observe local queries and never wait for the network to display data. User actions write to the local database first, so the UI updates immediately, and the change is recorded in an outbox. A sync engine runs in the background: it pushes outbox entries to the server and pulls server changes into the database. The network affects how fresh the data is, never whether the app works.

That differs from "online-first with a cache", where the server response is the truth and the cache only speeds up the first paint, and writes fail without a connection. Offline-first costs more: client-generated IDs, an outbox, a change feed with tombstones on the server, conflict rules, migrations on both sides, and sync status in the UI. I propose it when the product genuinely needs it (field work, logistics, notes, point of sale), not for a social feed.

### Q5. What is the outbox pattern and what makes it reliable?

The outbox is a local table of pending operations. When the user changes something, the app updates the record and inserts an outbox row describing the change in the same database transaction. A sync worker later sends outbox rows to the server and deletes each one when the server acknowledges it.

What makes it reliable: atomicity with the local write, so a crash cannot separate them; ordering, at least per record, so a create reaches the server before its updates; an idempotency key per entry, so a retry after a timeout cannot apply the change twice; distinguishing transient failures (retry with backoff) from permanent ones (park as failed and show the user); a single-flight runner so two triggers do not send the same entry twice; and observability: the UI can show pending and failed counts. The outbox survives app restarts because it lives in the database, not in memory.

### Q6. How does the client know what changed on the server?

The server exposes a change feed. The best version uses a monotonic cursor: every change (insert, update, delete) gets a sequence number, for example from a change-log table or the database's replication log. The client stores the last cursor it applied and asks for changes after it, in pages. Each page is applied in one local transaction together with the new cursor, so the client never records progress it did not make.

Deletes are part of the feed as tombstones. Tombstones are kept for a retention period; if a client's cursor is older than that, the server answers "resync required" and the client downloads a fresh snapshot. Using `updated_at` timestamps instead of a cursor is simpler but can skip records that commit out of order or share a timestamp, so if I must use timestamps I use the server's commit time, overlap the window and make applying idempotent.

### Q7. Two technicians edit the same job offline and both sync later. What happens?

That depends on the conflict policy, which should be decided per entity and per field before writing code. My default for business records is optimistic concurrency: each record has a server version; each outbox entry carries the version the user edited (`baseVersion`). The first push succeeds and bumps the version. The second push arrives with an old base version, so the server rejects it with 409 Conflict.

The second device then resolves: for fields where the server is authoritative (status driven by a workflow), it takes the server value and tells the user; for free-text notes, it keeps both edits; for independent fields, it merges per field and re-submits against the new version. For counters or inventory, I avoid the conflict entirely by sending operations ("used 2 units") instead of state ("stock is 5"). Silent last-writer-wins is acceptable only for low-value data such as personal preferences, and never with device clocks.

### Q8. Why should IDs be generated on the client?

Because a record created offline needs an identity before the server sees it. Other local records reference it (photos attached to a job created offline), the outbox refers to it, and the UI navigates to it. With server-generated IDs you would need a temporary ID and a remapping step after the create succeeds, updating every reference across tables, outbox entries and maybe navigation state, which is complex and error-prone.

Client-generated UUIDs avoid all of that, and they make creates idempotent: retrying "create job 018f..." twice is safe if the server upserts by ID. UUIDv7 is a good choice because it is time-ordered, which keeps SQLite's B-tree indexes compact compared with random UUIDv4. The server must validate that the client is allowed to create that ID and reject collisions, which are practically impossible (a UUIDv4 has 122 random bits, a UUIDv7 a millisecond timestamp plus 74). `randomUUID()` in `expo-crypto` creates v4; v7 needs a small library.

### Q9. How do you run schema migrations safely on the device?

Each schema version has a numbered migration. On startup, before any screen queries the database, I read the current version (`PRAGMA user_version`, or Drizzle's migrations table) and apply every migration after it in order, each in its own transaction, updating the version as it goes. With expo-sqlite I do this in `SQLiteProvider`'s `onInit`, which delays rendering children until it finishes; with Drizzle, `useMigrations` gates the UI.

Rules: migrations are append-only once shipped; prefer additive changes because SQLite's `ALTER TABLE` is limited (bigger changes create a new table, copy, drop and rename); test the full chain from every version still in the wild using real database files captured from old builds; and keep them fast, because they run on the user's startup path. If the local data is only a cache of server data, an emergency option is to drop and resync, but never when there are unsynced outbox entries.

### Q10. What does this code get wrong?

```typescript
async function completeJob(db: SQLiteDatabase, jobId: string) {
  await db.runAsync("UPDATE jobs SET status = 'done' WHERE id = ?", jobId);
  await AsyncStorage.setItem(`pending:${jobId}`, JSON.stringify({ status: 'done', at: Date.now() }));
  await api.completeJob(jobId);
  await AsyncStorage.removeItem(`pending:${jobId}`);
}
```

The local update and the pending marker are in two different stores, so a crash between them loses the upload or leaves a marker for a change that never happened. The function calls the API inline, so offline it throws, and the caller probably shows an error even though the local change succeeded; and there is no idempotency key, so a timeout followed by a retry may complete the job twice, which matters if completing triggers billing. Pending operations in AsyncStorage keys also have no ordering and are hard to query. And `Date.now()` from the device is used as if it were trustworthy.

The fix: one exclusive transaction that updates the job and inserts an outbox row (with a client-generated ID used as the idempotency key) in the same SQLite database; return immediately; let the sync engine push it with retries; and let the server stamp the completion time.

### Q11. How do you keep the UI in sync with the local database?

The UI should observe queries rather than load once. Options: Drizzle's `useLiveQuery` with expo-sqlite (with `enableChangeListener` on), which re-runs a typed query when its main table changes (not joined tables, and it can miss the commit of an exclusive transaction, because the events come before it); expo-sqlite's `addDatabaseChangeListener` with my own reload logic; op-sqlite's reactive queries; WatermelonDB's observable queries; or a store (TanStack Query with local query functions, or Zustand) that the repository invalidates after each write.

Performance details: debounce reloads, because a sync that writes 500 rows fires 500 change events; select only rendered columns and limit rows; and scope observation to the tables a screen uses. For very large lists I page from SQL (keyset pagination on an indexed column) rather than observing a query that returns everything.

### Q12. Which events should trigger sync, and can you rely on background sync?

App start after migrations, the app returning to the foreground, connectivity returning, a short debounce after local writes, a pull-to-refresh, and a silent push notification that tells the device there are server changes. Background sync through `expo-background-task` (BGTaskScheduler on iOS, WorkManager on Android) is useful, but the OS decides when it runs, based on battery, usage patterns and network; on iOS it may run rarely, and a user force-quitting the app stops it.

So the product must be correct with only foreground sync. Background runs and silent pushes reduce staleness; they do not carry correctness. All triggers go through one single-flight sync function that coalesces concurrent triggers into one follow-up run, so a foreground event and a network event arriving together do not run two syncs in parallel.

### Q13. How do you handle a very large initial sync, for example 200,000 records on first login?

Not by paging through the incremental change feed from cursor zero, which is slow and chatty. Options: a **snapshot**: the server prepares a compressed database file or bulk export for the user's scope, the app downloads it with a native background download, imports it (or opens a prepared SQLite file directly), and then continues with the incremental feed from the snapshot's cursor; **scoping**: sync only what the user needs now (the next two weeks of jobs, the user's own region) and fetch the rest on demand; and **progressive availability**: make the most important tables usable first.

On the client I insert in large transactions with prepared statements (thousands of rows per transaction, not one transaction per row), create indexes after bulk insert, and keep the JS thread free by using async APIs. I show real progress, and I make the import resumable, because users will background the app halfway through.

### Q14. How do you test offline-first sync?

The sync logic is mostly pure: given a local database state, an outbox and a server response, what is the new state. I test it with a real SQLite database in tests (a Node SQLite driver such as `node:sqlite` or `better-sqlite3` behind the same interface, because the native modules do not run in Jest) and a fake server that can delay, fail, return 409, or return pages out of the ideal order.

Scenarios I always cover: crash between local write and push (simulate by stopping after the transaction), crash in the middle of applying a pull page, duplicate delivery of the same page, push timeout followed by retry (assert one server-side effect thanks to the idempotency key), concurrent edits on two simulated devices, delete versus update conflicts, a tombstone for a record with pending local edits, and a migration from every shipped schema version with data in the outbox. End to end, I toggle airplane mode on real devices in Maestro or Detox flows.

> [!SENIOR]
> I also make the server side testable from the client's point of view: a "chaos" flag in staging that randomly delays or rejects sync requests. Most sync bugs only appear under bad networks, and QA cannot reproduce them by hand reliably.

### Q15. How do you encrypt an on-device database?

Use SQLCipher: expo-sqlite supports it through the `useSQLCipher` config plugin option (followed by a rebuild, not available in Expo Go), and op-sqlite has a SQLCipher build. After opening the database, run `PRAGMA key` with a key generated randomly per install and stored in the Keychain or Keystore. Verify that SQLCipher is actually linked (expo-sqlite documents `PRAGMA cipher_version`), because with plain SQLite `PRAGMA key` silently does nothing, which means you think you are encrypted when you are not. The key belongs to a connection, and `withExclusiveTransactionAsync` opens a new one, so test your transactions with encryption switched on.

Costs: some CPU overhead for page encryption, a larger binary, and key management: if the key is lost (Keystore invalidated, Keychain item deleted), the data is unrecoverable, so the app must be able to rebuild the database from the server, which is another reason to keep unsynced data small and pushed often.

### Q16. What does this query do to the JS thread, and how would you fix it?

```typescript
const all = await db.getAllAsync<Message>('SELECT * FROM messages');
const visible = all
  .filter((m) => m.conversationId === id)
  .sort((a, b) => b.createdAt - a.createdAt)
  .slice(0, 50);
```

The SQL runs on a native thread, but every row of the whole table, with every column (including large text bodies), is converted into a JavaScript object, and then filtered and sorted on the JS thread. With 100,000 messages that is a large allocation, a long garbage collection pause and a noticeable freeze, all to show 50 rows.

The fix is to let SQLite do the work: `SELECT id, body, sender_id, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 50`, with an index on `(conversation_id, created_at)`. For older messages, keyset pagination (`AND created_at < ?`) rather than `OFFSET`, which gets slower as the offset grows.

### Q17. How would you choose between building sync yourself and using a sync engine such as PowerSync?

I compare who owns the hard parts. Building it myself means a change feed with tombstones and cursors, an outbox, idempotent write endpoints, conflict rules, permission-scoped replication and resync paths on the backend, plus the client engine. It is transparent and has no vendor cost, but it is months of work for a team and a permanent maintenance load.

A sync engine (PowerSync, ElectricSQL, and others listed in Expo's local-first guide) provides replication from the backend database into local SQLite, live queries and a write path, and usually lets me define sync rules per user. The costs are coupling (the backend database and data model must fit the engine), pricing, and less control over conflict semantics.

My decision factors: how complex the conflict rules are (domain-specific rules favour custom sync), whether the backend database is supported, the team's backend capacity, data residency and compliance, and the exit cost. For a startup with a Postgres backend and simple rules, an engine is usually the faster path. For a large company with an existing event-sourced backend, custom sync on top of that event stream often fits better.

### Q18. What sync status should the UI show, and why does it matter?

Users of offline-capable apps need to trust that their work is safe. I show: a connection indicator that is subtle when online and clear when offline; a per-record marker for changes not yet uploaded ("Pending" or a small icon), driven by the outbox; failed items with a human-readable reason and actions (retry, discard, or open the conflict); and a "last synced at" time in a settings or account area. Before logout, if the outbox is not empty, I warn that unsynced changes will be lost, or block logout until they are pushed.

It matters operationally too: support teams can ask "do you see a pending marker?" instead of guessing, and the same data (pending count, oldest pending age, failure reasons) goes to analytics so we see sync health across the fleet.

### Q19. You are the lead for a field-service app moving from "online with caching" to offline-first. How do you plan the migration?

I would split it into stages that each ship value. First, put a repository layer between screens and data, so screens stop calling the API directly. Second, introduce SQLite (expo-sqlite with Drizzle) as a read cache for the main entities, filled by a pull sync, while writes still go online; this validates the schema, migrations and change feed with low risk. Third, add the outbox for one entity with simple conflict rules (for example job notes), behind a feature flag, and measure. Fourth, move the remaining writes, entity by entity, each with an agreed conflict policy and server-side idempotency.

In parallel the backend builds the change feed with tombstones, idempotency keys and version checks. I define success metrics (sync failure rate, pending queue age, conflicts per thousand edits, support tickets about lost work), add a remote kill switch per entity, and plan the logout and account-switch behaviour early, because "what happens to unsynced changes" is the question product managers forget and users never do.

## Problem solving

### Problem 1: Keyset pagination for a chat history

Write a repository method that returns the next page of messages older than a given message, efficiently, for a conversation with 200,000 messages.

#### Solution

```typescript
// db/messagesRepository.ts
import type { SQLiteDatabase } from 'expo-sqlite';

type MessageRow = { id: string; body: string; sender_id: string; created_at: number };

// Index once in a migration:
// CREATE INDEX idx_messages_conv_time ON messages(conversation_id, created_at DESC, id DESC);

export function olderMessages(db: SQLiteDatabase, conversationId: string, before?: { createdAt: number; id: string }, limit = 50) {
  if (!before) {
    return db.getAllAsync<MessageRow>(
      `SELECT id, body, sender_id, created_at FROM messages
       WHERE conversation_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ?`,
      conversationId, limit,
    );
  }
  // Row-value comparison: strictly older than the last row we have, ties broken by id.
  return db.getAllAsync<MessageRow>(
    `SELECT id, body, sender_id, created_at FROM messages
     WHERE conversation_id = ? AND (created_at, id) < (?, ?)
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    conversationId, before.createdAt, before.id, limit,
  );
}
```

Keyset pagination uses the index to jump straight to the boundary, so page 1,000 is as fast as page 1, unlike `OFFSET`, which must walk past every skipped row. Including `id` as a tie-breaker prevents skipping or duplicating messages with the same timestamp. SQLite supports row-value comparisons since 3.15.

### Problem 2: Coalesce outbox entries before pushing

The user edits the same job's title five times offline. The server API is state-based (`PATCH` with the final values). Write a function that merges consecutive pending `update` entries for the same record into one, while keeping `create` and `delete` semantics correct.

#### Solution

```typescript
type Entry = { id: string; recordId: string; op: 'create' | 'update' | 'delete'; payload: Record<string, unknown>; createdAt: number };

export function coalesce(entries: readonly Entry[]): Entry[] {
  const byRecord = new Map<string, Entry>();       // a Map keeps the position of the first insert

  for (const e of [...entries].sort((a, b) => a.createdAt - b.createdAt)) {
    const prev = byRecord.get(e.recordId);
    if (!prev) {
      byRecord.set(e.recordId, { ...e });
    } else if (e.op === 'delete') {
      if (prev.op === 'create') {
        byRecord.delete(e.recordId);                 // created and deleted offline: nothing to send
      } else {
        byRecord.set(e.recordId, { ...e, payload: {} });
      }
    } else if (e.op === 'update') {
      // create + update => create with merged fields; update + update => one update.
      byRecord.set(e.recordId, { ...prev, payload: { ...prev.payload, ...e.payload } });
    }
  }
  return [...byRecord.values()];
}
```

The merged entry keeps the first entry's ID (its idempotency key) and position. An edit that refers to another record created later (a job that now points to a new task) would therefore be sent too early, so do not merge across such an entry. This is only valid for state-based APIs; for command-based APIs ("increment by 2"), entries must not be merged this way. Run it inside the same transaction that rewrites the outbox, and never on entries that were already sent, even once: after a timeout the server may have applied them.

### Problem 3: Design review

A teammate proposes: "Offline mode: we cache API responses in MMKV, queue failed POST requests in memory and retry them when NetInfo says we are online, and use `updated_at` from the device to decide who wins conflicts." Review it.

#### Solution

- **Cached responses in MMKV**: fine for an instant first screen, but they cannot be queried or partially updated, and a local write does not update the cached list. Use SQLite as the source of truth for entities that change offline.
- **Queue in memory**: lost when the app is killed, which iOS does routinely in the background. The queue must be persisted, in the same database and transaction as the local change (outbox).
- **Queueing only failed requests**: the UI waited for a network round trip first, which is not offline-first, and a request that timed out may have succeeded on the server. Write locally first, queue always, send with an idempotency key.
- **Retry when NetInfo says online**: NetInfo is a hint (captive portals, flaky reachability); also retry on foreground and with backoff, and run a single-flight sync.
- **Device `updated_at` for conflicts**: device clocks are unreliable and user-adjustable. Use server versions with optimistic concurrency, or operations, and decide the policy per entity.
- **Missing pieces**: deletes (tombstones), pull of server changes with a cursor, migrations, sync status in the UI, permanent-failure handling, and what logout does with unsynced changes.

## Recap

- Use a database when you query, page, aggregate or need multi-record atomicity; almost every option is SQLite underneath.
- expo-sqlite (async and sync APIs, `SQLiteProvider` `onInit`, change listeners, SQLCipher, extensions, kv-store, web) is the Expo default; op-sqlite is the JSI speed option; Drizzle adds a typed schema, generated migrations and `useLiveQuery`.
- WatermelonDB offers lazy observable models and a sync protocol but releases slowly (0.28, April 2025): verify New Architecture compatibility. Realm's SDKs and Device Sync reached end of life on 30 September 2025: do not start new projects on it.
- Filter, sort and limit in SQL with indexes; async APIs keep the JS thread free; materialising rows is the real cost.
- Migrations run in order before the UI queries, each in a transaction, tracked with `PRAGMA user_version` or Drizzle's migrator.
- Offline-first: the local database is the UI's source of truth; writes go to the database plus an outbox in one transaction; sync pushes in order with idempotency keys and pulls by cursor with tombstones, saving the cursor in the same transaction.
- Generate IDs on the client (UUIDv7), choose conflict policies per entity (server wins, optimistic concurrency with versions, field merge, operations, CRDTs), and never trust device clocks.
- One single-flight sync triggered by start, foreground, connectivity, writes and pushes; background tasks are a bonus, not a guarantee.
- Show pending and failed states, and decide what logout does with unsynced changes.
