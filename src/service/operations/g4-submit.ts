import { randomBytes, randomUUID } from 'node:crypto';
import { BoundaryError } from '../../shared/errors.ts';
import type { ErrorCode } from '../../shared/errors.ts';
import { g4Limits, g4ViewLifetimeMs, g4ConfirmationLifetimeMs, g4PruneDue } from '../../shared/g4-submit-protocol.ts';
import type { G4ViewGrant, G4Phase } from '../../shared/g4-submit-protocol.ts';
import type { ConfigSelection } from '../../shared/configuration.ts';
import type { TargetIdentity } from '../../shared/identity.ts';
import type { ConfigurationWriteLock } from './configuration-lock.ts';

export type G4Outcome<P> = {
  readonly id: string; readonly owner: string; readonly step: string; readonly dependencies: readonly never[];
  readonly target: TargetIdentity; readonly parameters: P;
  readonly createdAt: number; readonly updatedAt: number;
  readonly phase: G4Phase; readonly code?: ErrorCode; readonly details?: unknown;
};
export type G4DispatchResult = { readonly outcome: 'accepted' | 'failed' | 'unknown'; readonly code?: ErrorCode; readonly details?: unknown };
export type G4LedgerView = { readonly id: string; readonly capability: string; readonly expiresAt: number; readonly target: TargetIdentity; readonly selection: ConfigSelection };
export type G4LedgerRecord<P, A = unknown> = {
  readonly view: G4LedgerView; readonly proof: string; readonly expiresAt: number;
  outcome: G4Outcome<P>; readonly controller: AbortController; readonly attachment?: A;
};

export interface G4GateOptions<P, A = unknown> {
  readonly serviceGeneration: string;
  readonly lock: ConfigurationWriteLock;
  readonly bind: (target: TargetIdentity, selection: ConfigSelection, signal: AbortSignal) => Promise<TargetIdentity>;
  readonly verifyPrepare?: (target: TargetIdentity, parameters: P, signal: AbortSignal, selection: ConfigSelection) => Promise<void>;
  readonly verifyExecute?: (record: G4LedgerRecord<P, A>, signal: AbortSignal) => Promise<void>;
  readonly dispatch: (record: G4LedgerRecord<P, A>, beforeDispatch: () => void, signal: AbortSignal) => Promise<G4DispatchResult>;
  readonly lockKey?: (target: TargetIdentity) => string;
  readonly dispatchTimeoutMs?: number;
  readonly step?: string;
}

export function createG4SubmitGate<P, A = unknown>(options: G4GateOptions<P, A>) {
  const views = new Map<string, G4LedgerView>();
  const records = new Map<string, G4LedgerRecord<P, A>>();
  const queued: G4LedgerRecord<P, A>[] = [];
  const locks = new Set<string>();
  let closed = false, running = 0, preparing = 0, opening = 0;
  const lockKeyOf = options.lockKey ?? ((target: TargetIdentity) => target.configIdentity);
  const dispatchTimeout = options.dispatchTimeoutMs ?? 12_000;

  function update(record: G4LedgerRecord<P, A>, phase: G4Phase, code?: ErrorCode, details?: unknown) {
    record.outcome = {
      id: record.outcome.id, owner: record.outcome.owner, step: record.outcome.step, dependencies: [],
      target: record.outcome.target, parameters: record.outcome.parameters,
      createdAt: record.outcome.createdAt, updatedAt: Date.now(), phase,
      ...(code ? { code } : {}),
      ...(details !== undefined ? { details } : record.outcome.details !== undefined ? { details: record.outcome.details } : {}),
    };
  }

  function prune() {
    const now = Date.now();
    for (const [id, v] of views) if (v.expiresAt <= now) views.delete(id);
    for (const [id, r] of records) {
      if (r.outcome.phase === 'prepared' && r.expiresAt <= now) update(r, 'cancelled', 'CONFIRMATION_EXPIRED');
      if (g4PruneDue(r.outcome, now)) records.delete(id);
    }
  }

  function view(grant: G4ViewGrant): G4LedgerView {
    const v = views.get(grant.id);
    if (closed || grant.serviceGeneration !== options.serviceGeneration || !v || v.expiresAt !== grant.expiresAt || v.expiresAt <= Date.now() || v.capability !== grant.capability) {
      throw new BoundaryError('VIEW_EXPIRED');
    }
    return v;
  }

  function current(record: G4LedgerRecord<P, A>): void {
    if (closed || record.controller.signal.aborted || record.outcome.phase === 'cancelled') throw new BoundaryError('QUERY_CANCELLED');
    if (!views.has(record.view.id) || record.view.expiresAt <= Date.now()) throw new BoundaryError('VIEW_EXPIRED');
    if (record.expiresAt <= Date.now()) throw new BoundaryError('CONFIRMATION_EXPIRED');
  }

  function cancel(record: G4LedgerRecord<P, A>) {
    if (['prepared', 'queued', 'checking'].includes(record.outcome.phase)) {
      update(record, 'cancelled', 'QUERY_CANCELLED');
      record.controller.abort();
      const index = queued.indexOf(record);
      if (index >= 0) queued.splice(index, 1);
    }
  }

  async function execute(record: G4LedgerRecord<P, A>) {
    const timeout = setTimeout(() => record.controller.abort(), dispatchTimeout);
    try {
      await options.lock.run(record.controller.signal, async () => {
        current(record);
        update(record, 'checking');
        if (options.verifyExecute) await options.verifyExecute(record, record.controller.signal);
        current(record);
        const result = await options.dispatch(record, () => {
          current(record);
          clearTimeout(timeout);
          update(record, 'dispatching');
        }, record.controller.signal);
        update(record, result.outcome, result.code, result.details);
      });
    } catch (error) {
      if (record.outcome.phase !== 'cancelled') {
        const dispatching = record.outcome.phase === 'dispatching';
        update(record, dispatching ? 'unknown' : 'failed', dispatching ? 'OPERATION_UNKNOWN' : error instanceof BoundaryError ? error.code : 'STATE_UNAVAILABLE');
      }
    } finally {
      clearTimeout(timeout);
      running--;
      locks.delete(lockKeyOf(record.view.target));
      pump();
    }
  }

  function pump() {
    while (!closed && running < g4Limits.running) {
      const index = queued.findIndex(record => !locks.has(lockKeyOf(record.view.target)));
      if (index < 0) return;
      const record = queued.splice(index, 1)[0];
      if (!record || record.outcome.phase !== 'queued') continue;
      running++;
      locks.add(lockKeyOf(record.view.target));
      void execute(record);
    }
  }

  function owned(grant: G4ViewGrant, id: string): G4LedgerRecord<P, A> {
    const owner = view(grant);
    const record = records.get(id);
    if (!record || record.view.id !== owner.id) throw new BoundaryError('NOT_FOUND');
    return record;
  }

  return {
    get state() {
      let inFlight = 0, unknown = 0;
      for (const record of records.values()) {
        if (['prepared', 'queued', 'checking', 'dispatching'].includes(record.outcome.phase)) inFlight++;
        if (record.outcome.phase === 'unknown') unknown++;
      }
      return { closed, views: views.size, records: records.size, queued: queued.length, running, inFlight, unknown };
    },
    phaseCounts(): Record<string, number> {
      const phases: Record<string, number> = {};
      for (const record of records.values()) phases[record.outcome.phase] = (phases[record.outcome.phase] ?? 0) + 1;
      return phases;
    },
    async open(selection: ConfigSelection, target: TargetIdentity, signal: AbortSignal): Promise<G4ViewGrant> {
      if (closed) throw new BoundaryError('SERVICE_CLOSED');
      if (opening >= g4Limits.opening || views.size >= g4Limits.views) throw new BoundaryError('QUERY_LIMIT');
      opening++;
      try {
        const bound = await options.bind(target, selection, signal);
        if (signal.aborted || closed) throw new BoundaryError('QUERY_CANCELLED');
        if (views.size >= g4Limits.views) throw new BoundaryError('QUERY_LIMIT');
        const capability = randomBytes(32).toString('hex');
        const id = randomUUID();
        const expiresAt = Date.now() + g4ViewLifetimeMs;
        views.set(id, { id, expiresAt, capability, target: bound, selection });
        return { id, capability, expiresAt, serviceGeneration: options.serviceGeneration };
      } finally { opening--; }
    },
    closeView(grant: G4ViewGrant) {
      const owner = view(grant);
      views.delete(owner.id);
      for (const record of records.values()) if (record.view.id === owner.id) cancel(record);
    },
    async prepare(grant: G4ViewGrant, parameters: P, attachment: A | undefined, signal: AbortSignal) {
      const owner = view(grant);
      if (preparing >= g4Limits.preparing || records.size >= g4Limits.records) throw new BoundaryError('QUERY_LIMIT');
      preparing++;
      try {
        if (options.verifyPrepare) await options.verifyPrepare(owner.target, parameters, signal, owner.selection);
        view(grant);
        if (signal.aborted || closed) throw new BoundaryError('QUERY_CANCELLED');
        if (records.size >= g4Limits.records) throw new BoundaryError('QUERY_LIMIT');
        const id = randomUUID();
        const proof = randomBytes(32).toString('hex');
        const now = Date.now();
        const expiresAt = Math.min(now + g4ConfirmationLifetimeMs, owner.expiresAt);
        const record: G4LedgerRecord<P, A> = {
          view: owner, proof, expiresAt, controller: new AbortController(),
          ...(attachment === undefined ? {} : { attachment }),
          outcome: { id, owner: owner.id, step: options.step ?? 'g4-submit', dependencies: [], target: owner.target, parameters, createdAt: now, updatedAt: now, phase: 'prepared' },
        };
        records.set(id, record);
        return { record, proof, expiresAt };
      } finally { preparing--; }
    },
    submit(grant: G4ViewGrant, id: string, proof: string): G4LedgerRecord<P, A> {
      const record = owned(grant, id);
      if (record.proof !== proof) throw new BoundaryError('FORBIDDEN');
      if (record.outcome.phase !== 'prepared') return record;
      if (queued.length >= g4Limits.queued) throw new BoundaryError('QUERY_LIMIT');
      current(record);
      update(record, 'queued');
      queued.push(record);
      pump();
      return record;
    },
    cancel(grant: G4ViewGrant, id: string) { const record = owned(grant, id); cancel(record); return record; },
    viewOf(grant: G4ViewGrant): G4LedgerView { return view(grant); },
    status(grant: G4ViewGrant, id: string): G4LedgerRecord<P, A> { return owned(grant, id); },
    outcomes(after?: string): { outcomes: G4Outcome<P>[]; next: string | null } {
      const values = [...records.values()].map(record => record.outcome).reverse();
      const offset = after ? values.findIndex(outcome => outcome.id === after) + 1 : 0;
      if (after && !offset) throw new BoundaryError('STALE_TARGET');
      const page = values.slice(offset, offset + g4Limits.outcomePage);
      return { outcomes: page, next: offset + page.length < values.length ? page.at(-1)?.id ?? null : null };
    },
    prune,
    close() { closed = true; views.clear(); for (const record of records.values()) cancel(record); queued.length = 0; },
  };
}

export type G4SubmitGate<P, A = unknown> = ReturnType<typeof createG4SubmitGate<P, A>>;

type StandardRequest<P> =
  | { kind: 'open'; target: TargetIdentity; selection: ConfigSelection }
  | { kind: 'close'; grant: G4ViewGrant }
  | { kind: 'prepare'; grant: G4ViewGrant; parameters: P }
  | { kind: 'cancel'; grant: G4ViewGrant; id: string }
  | { kind: 'submit'; grant: G4ViewGrant; id: string; proof: string }
  | { kind: 'outcomes'; after?: string | undefined };

export function createStandardG4Handler<P, R>(options: G4GateOptions<P> & {
  readonly parseRequest: (input: unknown) => StandardRequest<P>;
}) {
  const gate = createG4SubmitGate<P>(options);
  let closed = false;
  return {
    async handle(input: unknown, signal: AbortSignal): Promise<R> {
      if (closed) throw new BoundaryError('SERVICE_CLOSED');
      let request: StandardRequest<P>;
      try { request = options.parseRequest(input); } catch { throw new BoundaryError('INVALID_INPUT'); }
      gate.prune();
      if (request.kind === 'outcomes') {
        const page = gate.outcomes(request.after);
        return { protocol: 2, kind: 'outcomes', serviceGeneration: options.serviceGeneration, outcomes: page.outcomes, next: page.next } as R;
      }
      if (signal.aborted) throw new BoundaryError('QUERY_CANCELLED');
      if (request.kind === 'open') {
        const grant = await gate.open(request.selection, request.target, signal);
        return { protocol: 2, kind: 'view', grant } as R;
      }
      if (request.kind === 'close') { gate.closeView(request.grant); return { protocol: 2, kind: 'closed' } as R; }
      if (request.kind === 'prepare') {
        const prepared = await gate.prepare(request.grant, request.parameters, undefined, signal);
        return { protocol: 2, kind: 'confirmation', outcome: prepared.record.outcome, proof: prepared.proof, expiresAt: prepared.expiresAt } as R;
      }
      const record = request.kind === 'cancel' ? gate.cancel(request.grant, request.id) : gate.submit(request.grant, request.id, request.proof);
      return { protocol: 2, kind: 'outcome', outcome: record.outcome } as R;
    },
    counts: () => gate.phaseCounts(),
    close() { closed = true; gate.close(); },
  };
}
