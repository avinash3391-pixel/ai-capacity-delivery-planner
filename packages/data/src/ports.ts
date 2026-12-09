import type { PlanningDataset } from '@planner/domain';
import type { RelayStore } from './relay-store.js';

export const plannerTopics = [
  'source.changed',
  'snapshot.recompute',
  'alerts.evaluate',
  'knowledge.ingest',
  'alerts.deliver',
  'digest.deliver'
] as const;
export type PlannerTopic = (typeof plannerTopics)[number];

/** Topics each subscription handles (one topic per message subject on the planner-events topic). */
export const plannerSubscriptions = {
  'snapshot-recompute': ['source.changed', 'snapshot.recompute'],
  'alerts-evaluate': ['alerts.evaluate'],
  'knowledge-ingest': ['knowledge.ingest'],
  // Consumed by the Teams bot, which owns the conversation references for proactive messages.
  'teams-delivery': ['alerts.deliver', 'digest.deliver']
} as const satisfies Record<string, readonly PlannerTopic[]>;
export type PlannerSubscription = keyof typeof plannerSubscriptions;
/** Subscriptions the sync worker consumes. */
export const workerSubscriptions = ['snapshot-recompute', 'alerts-evaluate', 'knowledge-ingest'] as const;

/** Whether a subscription receives a topic; unknown subscription names receive every topic. */
export function subscriptionAccepts(subscription: string, topic: string): boolean {
  const topics = (plannerSubscriptions as Record<string, readonly string[]>)[subscription];
  return !topics || topics.includes(topic);
}

export interface BusMessage {
  id: string;
  topic: PlannerTopic;
  teamId: string;
  payload: Record<string, unknown>;
}

export interface StoredDataset {
  id: string;
  teamId: string;
  inputHash: string;
  source: string;
  dataset: PlanningDataset;
  createdAt: string;
}

export interface DatasetStore {
  /** Idempotent: an identical dataset (same hash) is stored once. */
  saveDataset(
    teamId: string,
    dataset: PlanningDataset,
    source: string
  ): Promise<{ snapshot: StoredDataset; created: boolean }>;
  latestDataset(teamId: string): Promise<StoredDataset | undefined>;
}

export interface ManagerLeaveInput {
  id?: string;
  employeeId: string;
  startDate: string;
  endDate: string;
  hoursPerDay?: number;
  reason: string;
}

export interface ManagerLeaveOverride extends ManagerLeaveInput {
  id: string;
  teamId: string;
  actor: string;
  revision: number;
  active: boolean;
  reconciled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ManagerLeaveStore {
  list(teamId: string, employeeId?: string): Promise<ManagerLeaveOverride[]>;
  save(teamId: string, actor: string, input: ManagerLeaveInput): Promise<ManagerLeaveOverride>;
  revoke(teamId: string, id: string, actor: string): Promise<ManagerLeaveOverride | undefined>;
  reconcile(teamId: string, id: string, actor: string): Promise<ManagerLeaveOverride | undefined>;
}

export interface ManagerMembershipInput {
  id?: string;
  employeeId: string;
  action: 'INCLUDE' | 'EXCLUDE';
  reason: string;
}

export interface ManagerMembershipOverride extends ManagerMembershipInput {
  id: string;
  teamId: string;
  actor: string;
  revision: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ManagerMembershipStore {
  list(teamId: string, employeeId?: string): Promise<ManagerMembershipOverride[]>;
  save(teamId: string, actor: string, input: ManagerMembershipInput): Promise<ManagerMembershipOverride>;
  revoke(teamId: string, id: string, actor: string): Promise<ManagerMembershipOverride | undefined>;
}

export interface ManagerPlanningSettingsInput {
  planningStartDate?: string;
  planningEndDate?: string;
  hoursPerWorkday?: number;
  workdaysPerWeek?: number;
  targetWorkItemId?: string;
  targetDate?: string;
  currentSprintName?: string;
  reason: string;
}

export interface ManagerPlanningSettings extends ManagerPlanningSettingsInput {
  id: string;
  teamId: string;
  actor: string;
  revision: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ManagerPlanningSettingsStore {
  get(teamId: string): Promise<ManagerPlanningSettings | undefined>;
  save(teamId: string, actor: string, input: ManagerPlanningSettingsInput): Promise<ManagerPlanningSettings>;
  /** Sets exactly these values (omitted values are cleared) and re-activates the settings. */
  replace(teamId: string, actor: string, input: ManagerPlanningSettingsInput): Promise<ManagerPlanningSettings>;
  revoke(teamId: string, actor: string): Promise<ManagerPlanningSettings | undefined>;
}

export interface AuditEventInput {
  teamId: string;
  actor: string;
  action: string;
  subject?: string;
  details?: Record<string, unknown>;
}

export interface AuditLog {
  append(event: AuditEventInput): Promise<void>;
  recent(teamId: string, limit: number): Promise<(AuditEventInput & { occurredAt: string })[]>;
  /** Events with fromIso <= occurredAt < toIso, oldest first. */
  between(teamId: string, fromIso: string, toIso: string): Promise<(AuditEventInput & { occurredAt: string })[]>;
}

/** One engine forecast for an epic, keyed by the dataset it was computed from. */
export interface ForecastPrediction {
  teamId: string;
  epicId: string;
  inputHash: string;
  engineVersion: string;
  asOfDate: string;
  targetDate?: string;
  predictedCompletion?: string;
  p50?: string;
  p85?: string;
  verdict?: string;
}

export interface DeliveryOutcome {
  teamId: string;
  epicId: string;
  completedDate: string;
}

/** alerts.deliver payload. */
export interface AlertDelivery {
  epicId: string;
  alerts: { severity: 'HIGH' | 'MEDIUM' | 'LOW'; message: string }[];
}

/** digest.deliver payload: the weekly summary posted to Teams. */
export interface WeeklyDigest {
  week: string;
  teamName: string;
  epicId: string;
  targetDate: string;
  completionDate?: string;
  health: string;
  riskIndex: number;
  shortfallHours: number;
  risks: { severity: 'HIGH' | 'MEDIUM' | 'LOW'; message: string }[];
  recommendations: string[];
  calibration: { status: string; predictions: number; p85Coverage?: number };
  feedback: { positive: number; negative: number };
}

/** Learning loop: predictions are recorded once per dataset; the first observed completion wins. */
export interface LearningStore {
  recordPrediction(prediction: ForecastPrediction): Promise<boolean>;
  recordOutcome(outcome: DeliveryOutcome): Promise<boolean>;
  predictions(teamId: string, epicId?: string): Promise<ForecastPrediction[]>;
  outcomes(teamId: string): Promise<DeliveryOutcome[]>;
}

export interface OutboxEntry {
  id: string;
  teamId: string;
  topic: PlannerTopic;
  payload: Record<string, unknown>;
  attempts: number;
}

export interface Outbox {
  enqueue(teamId: string, topic: PlannerTopic, payload: Record<string, unknown>): Promise<void>;
  claimPending(limit: number): Promise<OutboxEntry[]>;
  markDispatched(id: string): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
}

export interface MessageBus {
  publish(message: BusMessage): Promise<void>;
  subscribe(subscription: string, handler: (message: BusMessage) => Promise<void>): Promise<() => Promise<void>>;
}

export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

export interface IdempotencyStore {
  /** True the first time a key is seen within the TTL. */
  claim(key: string, ttlSeconds: number): Promise<boolean>;
  /** Frees a claim whose work failed, so a redelivery is processed. */
  release(key: string): Promise<void>;
}

export interface RateLimiter {
  hit(key: string, limit: number, windowSeconds: number): Promise<{ allowed: boolean; remaining: number }>;
}

export interface BlobStore {
  put(container: string, name: string, body: string | Buffer, contentType?: string): Promise<void>;
  get(container: string, name: string): Promise<Buffer | undefined>;
  exists(container: string, name: string): Promise<boolean>;
}

export interface DataPlatform {
  kind: 'memory' | 'azure';
  datasets: DatasetStore;
  managerLeaves: ManagerLeaveStore;
  managerMembership: ManagerMembershipStore;
  managerPlanning: ManagerPlanningSettingsStore;
  audit: AuditLog;
  learning: LearningStore;
  outbox: Outbox;
  bus: MessageBus;
  cache: Cache;
  idempotency: IdempotencyStore;
  rateLimiter: RateLimiter;
  blobs: BlobStore;
  relay: RelayStore;
  close(): Promise<void>;
}
