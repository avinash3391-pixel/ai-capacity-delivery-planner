import type pg from 'pg';
import type { Network, Workspace } from '@planner/domain/relay';
import { withTeam } from './postgres.js';

/** Cross-team exchange state (everything in a Network except the per-team workspaces). */
export type ExchangeState = Omit<Network, 'workspaces'>;

export interface RelaySnapshot {
  network: Network;
  versions: { exchange: number; workspaces: Record<string, number> };
}

export interface RelayUpdate {
  workspaces?: Record<string, { state: Workspace; expectedVersion: number }>;
  exchange?: { state: ExchangeState; expectedVersion: number };
  actor: string;
}

export class RelayConflictError extends Error {
  constructor(message = 'The plan was changed by someone else. Reload and try again.') {
    super(message);
    this.name = 'RelayConflictError';
  }
}

/** Relay workspaces (one per team, team-isolated) and the shared exchange, saved atomically with optimistic versions. */
export interface RelayStore {
  load(): Promise<RelaySnapshot | undefined>;
  /** Stores the initial network only when nothing is stored yet. */
  seed(network: Network, actor: string): Promise<RelaySnapshot>;
  save(update: RelayUpdate): Promise<RelaySnapshot>;
  /** Optional sandbox-only reset back to a fresh seed snapshot. */
  reset?(network: Network, actor: string): Promise<RelaySnapshot>;
}

const split = (network: Network): { exchange: ExchangeState; workspaces: Record<string, Workspace> } => {
  const { workspaces, ...exchange } = network;
  return { exchange, workspaces };
};

export class MemoryRelayStore implements RelayStore {
  private snapshot: RelaySnapshot | undefined;

  async load() {
    return this.snapshot ? structuredClone(this.snapshot) : undefined;
  }

  async seed(network: Network) {
    if (!this.snapshot) {
      this.snapshot = {
        network: structuredClone(network),
        versions: { exchange: 1, workspaces: Object.fromEntries(Object.keys(network.workspaces).map((id) => [id, 1])) }
      };
    }
    return structuredClone(this.snapshot);
  }

  async reset(network: Network) {
    this.snapshot = {
      network: structuredClone(network),
      versions: { exchange: 1, workspaces: Object.fromEntries(Object.keys(network.workspaces).map((id) => [id, 1])) }
    };
    return structuredClone(this.snapshot);
  }

  async save(update: RelayUpdate) {
    const current = this.snapshot;
    if (!current) throw new RelayConflictError('Nothing to update; the workspace is not initialised.');
    if (update.exchange && update.exchange.expectedVersion !== current.versions.exchange) throw new RelayConflictError();
    for (const [teamId, change] of Object.entries(update.workspaces ?? {})) {
      if (change.expectedVersion !== (current.versions.workspaces[teamId] ?? 0)) throw new RelayConflictError();
    }
    const next = structuredClone(current);
    if (update.exchange) {
      next.network = { ...structuredClone(update.exchange.state), workspaces: next.network.workspaces };
      next.versions.exchange += 1;
    }
    for (const [teamId, change] of Object.entries(update.workspaces ?? {})) {
      next.network.workspaces[teamId] = structuredClone(change.state);
      next.versions.workspaces[teamId] = (next.versions.workspaces[teamId] ?? 0) + 1;
    }
    this.snapshot = next;
    return structuredClone(next);
  }
}

interface WorkspaceRow {
  team_id: string;
  state: Workspace;
  version: number;
}

interface ExchangeRow {
  state: ExchangeState;
  version: number;
}

/** PostgreSQL adapter: relay_workspaces is team-isolated by row-level security; relay_exchange is shared by design. */
export class PostgresRelayStore implements RelayStore {
  constructor(private readonly pool: pg.Pool) {}

  async load(): Promise<RelaySnapshot | undefined> {
    const exchange = await this.pool.query<ExchangeRow>("SELECT state, version FROM relay_exchange WHERE id = 'network'");
    const row = exchange.rows[0];
    if (!row) return undefined;
    const workspaces: Record<string, Workspace> = {};
    const versions: Record<string, number> = {};
    for (const team of row.state.teams) {
      const result = await withTeam(this.pool, team.id, (client) =>
        client.query<WorkspaceRow>('SELECT team_id, state, version FROM relay_workspaces WHERE team_id = $1', [team.id])
      );
      const found = result.rows[0];
      if (found) {
        workspaces[team.id] = found.state;
        versions[team.id] = found.version;
      }
    }
    return { network: { ...row.state, workspaces }, versions: { exchange: row.version, workspaces: versions } };
  }

  async seed(network: Network, actor: string): Promise<RelaySnapshot> {
    const existing = await this.load();
    if (existing) return existing;
    const { exchange, workspaces } = split(network);
    for (const team of exchange.teams) {
      await this.pool.query('INSERT INTO teams (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [team.id, team.name]);
    }
    await this.pool.query(
      "INSERT INTO relay_exchange (id, state, version, updated_by) VALUES ('network', $1, 1, $2) ON CONFLICT (id) DO NOTHING",
      [JSON.stringify(exchange), actor]
    );
    for (const [teamId, state] of Object.entries(workspaces)) {
      await withTeam(this.pool, teamId, (client) =>
        client.query(
          'INSERT INTO relay_workspaces (team_id, state, version, updated_by) VALUES ($1, $2, 1, $3) ON CONFLICT (team_id) DO NOTHING',
          [teamId, JSON.stringify(state), actor]
        )
      );
    }
    return (await this.load()) as RelaySnapshot;
  }

  async save(update: RelayUpdate): Promise<RelaySnapshot> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (update.exchange) {
        const result = await client.query(
          "UPDATE relay_exchange SET state = $1, version = version + 1, updated_by = $2, updated_at = now() WHERE id = 'network' AND version = $3",
          [JSON.stringify(update.exchange.state), update.actor, update.exchange.expectedVersion]
        );
        if (result.rowCount !== 1) throw new RelayConflictError();
      }
      for (const [teamId, change] of Object.entries(update.workspaces ?? {})) {
        await client.query("SELECT set_config('app.team_id', $1, true)", [teamId]);
        const result = await client.query(
          'UPDATE relay_workspaces SET state = $1, version = version + 1, updated_by = $2, updated_at = now() WHERE team_id = $3 AND version = $4',
          [JSON.stringify(change.state), update.actor, teamId, change.expectedVersion]
        );
        if (result.rowCount !== 1) throw new RelayConflictError();
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return (await this.load()) as RelaySnapshot;
  }
}
