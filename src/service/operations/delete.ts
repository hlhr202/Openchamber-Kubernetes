import type { ErrorCode } from '../../shared/errors.ts';
import { deleteRequestSchema } from '../../shared/delete-protocol.ts';
import type { DeleteParameters, DeleteResponse } from '../../shared/delete-protocol.ts';
import type { ConfigSelection } from '../../shared/configuration.ts';
import type { TargetIdentity } from '../../shared/identity.ts';
import { bindResourceTarget } from '../queries/resource-target.ts';
import type { createConfigReader } from '../queries/config-source.ts';
import type { createResourceGateway } from '../queries/resource-gateway.ts';
import type { ConfigurationWriteLock } from './configuration-lock.ts';
import { createStandardG4Handler } from './g4-submit.ts';

export type DeleteDispatch = { target: TargetIdentity; selection: ConfigSelection; parameters: DeleteParameters; notAfter: number };
export type DeleteResult = { readonly outcome: 'accepted' | 'rejected' | 'not-submitted' | 'unknown'; readonly code?: ErrorCode };

export function createDeleteOperations(options: {
  serviceGeneration: string; config: ReturnType<typeof createConfigReader>; resources: ReturnType<typeof createResourceGateway>;
  execute: (input: DeleteDispatch, beforeDispatch: () => void, signal: AbortSignal) => Promise<DeleteResult>; lock: ConfigurationWriteLock;
}) {
  return createStandardG4Handler<DeleteParameters, DeleteResponse>({
    serviceGeneration: options.serviceGeneration, lock: options.lock, step: 'delete-request',
    parseRequest: input => deleteRequestSchema.parse(input),
    bind: async (target, selection, signal) => bindResourceTarget(target, await options.config.read(selection, signal), options.serviceGeneration),
    verifyPrepare: async (target, parameters, signal, selection) => { await options.resources.verifyReference({ target, selection, reference: parameters.reference }, signal); },
    dispatch: async (record, beforeDispatch, signal) => {
      const result = await options.execute({ target: record.view.target, selection: record.view.selection, parameters: record.outcome.parameters, notAfter: record.expiresAt }, beforeDispatch, signal);
      return { outcome: result.outcome === 'accepted' ? 'accepted' : result.outcome === 'unknown' ? 'unknown' : 'failed', ...(result.code ? { code: result.code } : {}) };
    },
  });
}
