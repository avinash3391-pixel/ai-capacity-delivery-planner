import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import type { PlanningDataset } from '@planner/domain';
import type {
  AuditEventInput,
  AuditLog,
  DatasetStore,
  DeliveryOutcome,
  ForecastPrediction,
  LearningStore,
  Outbox,
  OutboxEntry,
  PlannerTopic,
  StoredDataset
} from './ports.js';
import { datasetHash } from './snapshots.js';

/** Bundled apps and migration jobs set MIGRATIONS_DIR; source runs use the package folder. */
function migrationsFolder(): string {
  return process.env.MIGRATIONS_DIR || fileURLToPath(new URL('../migrations/', import.meta.url).href);
}

async function migrationFiles(direction: 'up' | 'down') {
  const folder = migrationsFolder();
  const files = (await readdir(folder)).filter((file) => file.endsWith(`.${direction}.sql`)).sort();
  return files.map((file) => ({ version: file.split('_')[0], path: join(folder, file) }));
}

/** Applies pending migrations in order, each in its own transaction. */
export async function migrateUp(pool: pg.Pool): Promise<string[]> {
  await pool.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())'
  );
  const applied = new Set(
    (await pool.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map((row) => row.version)
  );
  const done: string[] = [];
  for (const { version, path } of await migrationFiles('up')) {
    if (applied.has(version)) continue;
    await inTransaction(pool, async (client) => {
      await client.query(await readFile(path, 'utf8'));
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
    });
    done.push(version);
  }
  return done;
}

/** Reverts applied migrations newest-first down to (but excluding) `toVersion`. */
export async function migrateDown(pool: pg.Pool, toVersion = '0000'): Promise<string[]> {
  const applied = (await pool.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version DESC'))
    .rows;
  const downFiles = new Map((await migrationFiles('down')).map((entry) => [entry.version, entry.path]));
  const reverted: string[] = [];
  for (const { version } of applied) {
    if (version <= toVersion) break;
    const path = downFiles.get(version);
    if (!path) throw new Error(`Migration ${version} has no down script.`);
    await inTransaction(pool, async (client) => {
      await client.query(await readFile(path, 'utf8'));
      await client.query('DELETE FROM schema_migrations WHERE version = $1', [version]);
    });
    reverted.push(version);
  }
  return reverted;
}

const IDENTITY_NAME = /^[A-Za-z0-9-]+$/;

/**
 * Entra-authenticated Azure PostgreSQL (run as the server's Entra admin): creates roles for the apps' managed
 * identities and grants data access only. Re-run after every migration so new tables are covered; RLS still applies.
 */
export async function grantAppRoles(pool: pg.Pool, identities: string[]): Promise<void> {
  for (const identity of identities) {
    if (!IDENTITY_NAME.test(identity)) throw new Error(`Invalid identity name: ${identity}`);
    const existing = await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [identity]);
    if (!existing.rowCount) await pool.query('SELECT * FROM pgaadauth_create_principal($1, false, false)', [identity]);
    await pool.query(`GRANT USAGE ON SCHEMA public TO "${identity}"`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${identity}"`);
    await pool.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${identity}"`);
  }
}

async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Runs work with row-level security scoped to one team for the transaction. */
export function withTeam<T>(pool: pg.Pool, teamId: string, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return inTransaction(pool, async (client) => {
    await client.query("SELECT set_config('app.team_id', $1, true)", [teamId]);
    return work(client);
  });
}

export async function ensureTeam(pool: pg.Pool, teamId: string, name: string): Promise<void> {
  await pool.query('INSERT INTO teams (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [teamId, name]);
}

interface DatasetRow {
  id: string;
  team_id: string;
  input_hash: string;
  source: string;
  dataset: PlanningDataset;
  created_at: Date;
}

const toStored = (row: DatasetRow): StoredDataset => ({
  id: String(row.id),
  teamId: row.team_id,
  inputHash: row.input_hash,
  source: row.source,
  dataset: row.dataset,
  createdAt: row.created_at.toISOString()
});

export class PostgresDatasetStore implements DatasetStore {
  constructor(private readonly pool: pg.Pool) {}

  async saveDataset(teamId: string, dataset: PlanningDataset, source: string) {
    await ensureTeam(this.pool, teamId, dataset.teamName);
    const inputHash = datasetHash(dataset);
    return withTeam(this.pool, teamId, async (client) => {
      const inserted = await client.query<DatasetRow>(
        `INSERT INTO dataset_snapshots (team_id, input_hash, as_of_date, source, dataset)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (team_id, input_hash) DO NOTHING RETURNING *`,
        [teamId, inputHash, dataset.asOfDate ?? null, source, JSON.stringify(dataset)]
      );
      if (inserted.rows[0]) return { snapshot: toStored(inserted.rows[0]), created: true };
      const existing = await client.query<DatasetRow>(
        'SELECT * FROM dataset_snapshots WHERE team_id = $1 AND input_hash = $2',
        [teamId, inputHash]
      );
      return { snapshot: toStored(existing.rows[0]), created: false };
    });
  }

  async latestDataset(teamId: string) {
    return withTeam(this.pool, teamId, async (client) => {
      const result = await client.query<DatasetRow>(
        'SELECT * FROM dataset_snapshots WHERE team_id = $1 ORDER BY id DESC LIMIT 1',
        [teamId]
      );
      return result.rows[0] ? toStored(result.rows[0]) : undefined;
    });
  }
}

export class PostgresAuditLog implements AuditLog {
  constructor(private readonly pool: pg.Pool) {}

  async recent(teamId: string, limit: number) {
    return this.query(
      teamId,
      'SELECT team_id, actor, action, subject, details, occurred_at FROM audit_events WHERE team_id = $1 ORDER BY id DESC LIMIT $2',
      [teamId, limit]
    );
  }

  async between(teamId: string, fromIso: string, toIso: string) {
    return this.query(
      teamId,
      'SELECT team_id, actor, action, subject, details, occurred_at FROM audit_events WHERE team_id = $1 AND occurred_at >= $2 AND occurred_at < $3 ORDER BY id',
      [teamId, fromIso, toIso]
    );
  }

  private query(teamId: string, sql: string, values: unknown[]) {
    return withTeam(this.pool, teamId, async (client) => {
      const result = await client.query<{
        team_id: string;
        actor: string;
        action: string;
        subject: string | null;
        details: Record<string, unknown>;
        occurred_at: Date;
      }>(sql, values);
      return result.rows.map((row) => ({
        teamId: row.team_id,
        actor: row.actor,
        action: row.action,
        subject: row.subject ?? undefined,
        details: row.details,
        occurredAt: row.occurred_at.toISOString()
      }));
    });
  }

  async append(event: AuditEventInput) {
    await withTeam(this.pool, event.teamId, (client) =>
      client.query('INSERT INTO audit_events (team_id, actor, action, subject, details) VALUES ($1, $2, $3, $4, $5)', [
        event.teamId,
        event.actor,
        event.action,
        event.subject ?? null,
        JSON.stringify(event.details ?? {})
      ])
    );
  }
}

/**
 * Transactional outbox. Enqueue runs under the team's RLS scope; claiming spans teams and must use the
 * sync-worker role (BYPASSRLS) in deployed environments.
 */
export class PostgresLearningStore implements LearningStore {
  constructor(private readonly pool: pg.Pool) {}

  async recordPrediction(prediction: ForecastPrediction) {
    return withTeam(this.pool, prediction.teamId, async (client) => {
      const result = await client.query(
        `INSERT INTO forecast_predictions
           (team_id, epic_id, input_hash, engine_version, as_of_date, target_date, predicted_completion, p50, p85, verdict)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (team_id, epic_id, input_hash, engine_version) DO NOTHING`,
        [
          prediction.teamId,
          prediction.epicId,
          prediction.inputHash,
          prediction.engineVersion,
          prediction.asOfDate,
          prediction.targetDate ?? null,
          prediction.predictedCompletion ?? null,
          prediction.p50 ?? null,
          prediction.p85 ?? null,
          prediction.verdict ?? null
        ]
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  async recordOutcome(outcome: DeliveryOutcome) {
    return withTeam(this.pool, outcome.teamId, async (client) => {
      const result = await client.query(
        'INSERT INTO delivery_outcomes (team_id, epic_id, completed_date) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [outcome.teamId, outcome.epicId, outcome.completedDate]
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  async predictions(teamId: string, epicId?: string) {
    return withTeam(this.pool, teamId, async (client) => {
      // Dates are returned as text so no time-zone conversion can shift them.
      const result = await client.query<Record<string, string | null>>(
        `SELECT team_id, epic_id, input_hash, engine_version, verdict,
                to_char(as_of_date, 'YYYY-MM-DD') AS as_of_date,
                to_char(target_date, 'YYYY-MM-DD') AS target_date,
                to_char(predicted_completion, 'YYYY-MM-DD') AS predicted_completion,
                to_char(p50, 'YYYY-MM-DD') AS p50,
                to_char(p85, 'YYYY-MM-DD') AS p85
           FROM forecast_predictions
          WHERE team_id = $1 AND ($2::text IS NULL OR epic_id = $2)
          ORDER BY as_of_date, id`,
        [teamId, epicId ?? null]
      );
      return result.rows.map((row) => ({
        teamId: String(row.team_id),
        epicId: String(row.epic_id),
        inputHash: String(row.input_hash),
        engineVersion: String(row.engine_version),
        asOfDate: String(row.as_of_date),
        targetDate: row.target_date ?? undefined,
        predictedCompletion: row.predicted_completion ?? undefined,
        p50: row.p50 ?? undefined,
        p85: row.p85 ?? undefined,
        verdict: row.verdict ?? undefined
      }));
    });
  }

  async outcomes(teamId: string) {
    return withTeam(this.pool, teamId, async (client) => {
      const result = await client.query<{ epic_id: string; completed_date: string }>(
        "SELECT epic_id, to_char(completed_date, 'YYYY-MM-DD') AS completed_date FROM delivery_outcomes WHERE team_id = $1",
        [teamId]
      );
      return result.rows.map((row) => ({ teamId, epicId: row.epic_id, completedDate: row.completed_date }));
    });
  }
}

export class PostgresOutbox implements Outbox {
  constructor(private readonly pool: pg.Pool) {}

  async enqueue(teamId: string, topic: PlannerTopic, payload: Record<string, unknown>) {
    await withTeam(this.pool, teamId, (client) =>
      client.query('INSERT INTO outbox (team_id, topic, payload) VALUES ($1, $2, $3)', [
        teamId,
        topic,
        JSON.stringify(payload)
      ])
    );
  }

  async claimPending(limit: number): Promise<OutboxEntry[]> {
    const result = await this.pool.query<{
      id: string;
      team_id: string;
      topic: PlannerTopic;
      payload: Record<string, unknown>;
      attempts: number;
    }>(
      'SELECT id, team_id, topic, payload, attempts FROM outbox WHERE dispatched_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED',
      [limit]
    );
    return result.rows.map((row) => ({
      id: String(row.id),
      teamId: row.team_id,
      topic: row.topic,
      payload: row.payload,
      attempts: row.attempts
    }));
  }

  async markDispatched(id: string) {
    await this.pool.query('UPDATE outbox SET dispatched_at = now() WHERE id = $1', [id]);
  }

  async markFailed(id: string, error: string) {
    await this.pool.query('UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1', [
      id,
      error.slice(0, 2000)
    ]);
  }
}

export function toVectorLiteral(embedding: number[]): string {
  if (!embedding.every(Number.isFinite)) throw new Error('Embedding values must be finite numbers.');
  return `[${embedding.join(',')}]`;
}

export async function upsertWorkItemEmbedding(
  pool: pg.Pool,
  teamId: string,
  workItemId: string,
  contentHash: string,
  embedding: number[]
): Promise<void> {
  await withTeam(pool, teamId, (client) =>
    client.query(
      `INSERT INTO work_item_embeddings (team_id, work_item_id, content_hash, embedding) VALUES ($1, $2, $3, $4)
       ON CONFLICT (team_id, work_item_id) DO UPDATE SET content_hash = EXCLUDED.content_hash, embedding = EXCLUDED.embedding`,
      [teamId, workItemId, contentHash, toVectorLiteral(embedding)]
    )
  );
}

export async function nearestWorkItems(
  pool: pg.Pool,
  teamId: string,
  embedding: number[],
  limit = 5
): Promise<{ workItemId: string; distance: number }[]> {
  return withTeam(pool, teamId, async (client) => {
    const result = await client.query<{ work_item_id: string; distance: number }>(
      'SELECT work_item_id, embedding <=> $1 AS distance FROM work_item_embeddings ORDER BY embedding <=> $1 LIMIT $2',
      [toVectorLiteral(embedding), limit]
    );
    return result.rows.map((row) => ({ workItemId: row.work_item_id, distance: Number(row.distance) }));
  });
}
