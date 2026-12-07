import { BoundaryError } from '../shared/errors.ts';
import type { ErrorCode } from '../shared/errors.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import { configSelectionSchema } from '../shared/configuration.ts';
import { sameTarget } from '../shared/identity.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { G4ViewGrant } from '../shared/g4-submit-protocol.ts';
import type { TreeTransport } from './tree-source.ts';
import { postJson } from './rpc.ts';

export type G4ClientState<Outcome> = {
  readonly phase: 'idle' | 'preparing' | 'confirm' | 'submitting' | 'result' | 'error';
  readonly history: readonly Outcome[];
  readonly outcome?: Outcome;
  readonly expiresAt?: number;
  readonly next?: string | null;
  readonly error?: ErrorCode;
};

type G4OutcomeBase = { readonly id: string; readonly owner: string; readonly target: TargetIdentity; readonly phase: string };
type G4Confirmation<Outcome> = { readonly kind: 'confirmation'; readonly outcome: Outcome; readonly proof: string; readonly expiresAt: number };
type G4Response<Outcome> =
  | { readonly kind: 'view'; readonly grant: G4ViewGrant }
  | { readonly kind: 'closed' }
  | G4Confirmation<Outcome>
  | { readonly kind: 'outcome'; readonly outcome: Outcome }
  | { readonly kind: 'outcomes'; readonly outcomes: readonly Outcome[]; readonly next: string | null };

export class G4OperationClient<Outcome extends G4OutcomeBase> {
  readonly #request: TreeTransport;
  readonly #show: (state: G4ClientState<Outcome>) => void;
  readonly #path: string;
  readonly #parse: (value: unknown) => { success: true; data: G4Response<Outcome> } | { success: false };
  readonly #confirmationTag: string | undefined;
  #grant: G4ViewGrant | undefined;
  #confirmation: G4Confirmation<Outcome> | undefined;
  #outcome: Outcome | undefined;
  #history: readonly Outcome[] = [];
  #next: string | null = null;
  #phase: G4ClientState<Outcome>['phase'] = 'idle';
  #revision = 0;
  #calls = 0;
  #disposed = false;

  constructor(
    request: TreeTransport,
    show: (state: G4ClientState<Outcome>) => void,
    path: string,
    parse: (value: unknown) => { success: true; data: G4Response<Outcome> } | { success: false },
    confirmationTag?: string,
  ) {
    this.#request = request;
    this.#show = show;
    this.#path = path;
    this.#parse = parse;
    this.#confirmationTag = confirmationTag;
  }

  #emit(phase: G4ClientState<Outcome>['phase'], error?: ErrorCode) {
    this.#phase = phase;
    if (!this.#disposed) {
      this.#show({
        phase, history: this.#history, next: this.#next,
        ...(this.#outcome ? { outcome: this.#outcome } : {}),
        ...(this.#confirmation ? { expiresAt: this.#confirmation.expiresAt } : {}),
        ...(error ? { error } : {}),
      });
    }
  }

  async #rpc(payload: unknown): Promise<G4Response<Outcome>> {
    if (this.#calls >= 4) throw new BoundaryError('QUERY_LIMIT');
    this.#calls++;
    try { return await postJson(this.#request, this.#path, payload, this.#parse); }
    finally { this.#calls--; }
  }

  #release(grant: G4ViewGrant | undefined) {
    if (grant) void this.#rpc({ protocol: 2, kind: 'close', grant }).catch(() => {});
  }

  async prepareBody(target: TargetIdentity | undefined, selection: ConfigSelection, buildPrepare: (grant: G4ViewGrant) => unknown | Promise<unknown>) {
    if (this.#disposed || this.#phase === 'submitting') return;
    this.reset();
    const revision = ++this.#revision;
    const current = () => !this.#disposed && revision === this.#revision;
    this.#emit('preparing');
    try {
      if (!target) throw new BoundaryError('STALE_TARGET');
      const opened = await this.#rpc({ protocol: 2, kind: 'open', target, selection: configSelectionSchema.parse(selection) });
      if (opened.kind !== 'view' || opened.grant.serviceGeneration !== target.serviceGeneration) throw new BoundaryError('STALE_TARGET');
      if (!current()) { this.#release(opened.grant); return; }
      this.#grant = opened.grant;
      const result = await this.#rpc(await buildPrepare(opened.grant));
      if (!current()) return;
      if (result.kind !== 'confirmation' || !sameTarget(result.outcome.target, target) || result.outcome.owner !== opened.grant.id || result.outcome.phase !== 'prepared') {
        throw new BoundaryError('STALE_TARGET');
      }
      this.#confirmation = result;
      this.#outcome = result.outcome;
      this.#emit('confirm');
    } catch (error) {
      if (current()) this.#emit('error', error instanceof BoundaryError ? error.code : 'STATE_UNAVAILABLE');
    }
  }

  async submit() {
    if (this.#disposed || this.#phase !== 'confirm' || !this.#grant || !this.#confirmation) return;
    const grant = this.#grant, confirmation = this.#confirmation, revision = ++this.#revision;
    this.#emit('submitting');
    try {
      const payload = {
        protocol: 2, kind: 'submit', grant, id: confirmation.outcome.id, proof: confirmation.proof,
        ...(this.#confirmationTag ? { confirmation: this.#confirmationTag } : {}),
      };
      const result = await this.#rpc(payload);
      if (!this.#disposed && revision === this.#revision) {
        if (result.kind !== 'outcome' || result.outcome.id !== confirmation.outcome.id || !sameTarget(result.outcome.target, confirmation.outcome.target)) {
          throw new BoundaryError('STALE_TARGET');
        }
        this.#outcome = result.outcome;
        this.#confirmation = undefined;
        this.#emit('result');
      }
    } catch (error) {
      if (!this.#disposed && revision === this.#revision) {
        this.#confirmation = undefined;
        this.#emit('error', error instanceof BoundaryError ? error.code : 'OPERATION_UNKNOWN');
      }
    }
  }

  cancel() {
    if (this.#disposed || !this.#grant || !this.#outcome || this.#phase !== 'confirm') return;
    const grant = this.#grant, id = this.#outcome.id;
    ++this.#revision;
    void this.#rpc({ protocol: 2, kind: 'cancel', grant, id }).catch(() => {});
    this.#emit('result');
  }

  async outcomes(older = false) {
    if (this.#disposed) return;
    try {
      const page = await this.#rpc({ protocol: 2, kind: 'outcomes', ...(older && this.#next ? { after: this.#next } : {}) });
      if (this.#disposed) return;
      if (page.kind !== 'outcomes') throw new BoundaryError('STATE_UNAVAILABLE');
      this.#history = page.outcomes;
      this.#next = page.next;
      const matching = page.outcomes.find(v => v.id === this.#outcome?.id);
      if (matching) this.#outcome = matching;
      this.#emit(this.#phase === 'confirm' ? 'confirm' : this.#phase === 'idle' ? 'idle' : 'result');
    } catch (error) {
      if (!this.#disposed) this.#emit('error', error instanceof BoundaryError ? error.code : 'STATE_UNAVAILABLE');
    }
  }

  reset() {
    ++this.#revision;
    this.#release(this.#grant);
    this.#grant = undefined;
    this.#confirmation = undefined;
    this.#outcome = undefined;
    this.#history = [];
    this.#next = null;
    if (!this.#disposed) this.#emit('idle');
  }

  dispose() {
    if (this.#disposed) return;
    this.reset();
    this.#disposed = true;
  }
}
