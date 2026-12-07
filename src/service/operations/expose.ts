import { exposeRequestSchema } from '../../shared/expose-protocol.ts';
import type { ExposeParameters, ExposeResponse } from '../../shared/expose-protocol.ts';
import { bindResourceTarget } from '../queries/resource-target.ts';
import type { createConfigReader } from '../queries/config-source.ts';
import type { createResourceGateway } from '../queries/resource-gateway.ts';
import type { ConfigurationWriteLock } from './configuration-lock.ts';
import type { ExposeDispatch, ExposeResult } from '../adapters/expose-https.ts';
import { createStandardG4Handler } from './g4-submit.ts';

export function createExposeOperations(options: {
  serviceGeneration: string; config: ReturnType<typeof createConfigReader>; resources: ReturnType<typeof createResourceGateway>;
  execute: (input: ExposeDispatch, beforeDispatch: () => void, signal: AbortSignal) => Promise<ExposeResult>; lock: ConfigurationWriteLock;
}) {
  return createStandardG4Handler<ExposeParameters, ExposeResponse>({
    serviceGeneration: options.serviceGeneration, lock: options.lock, step: 'expose-request',
    parseRequest: input => exposeRequestSchema.parse(input),
    bind: async (target, selection, signal) => bindResourceTarget(target, await options.config.read(selection, signal), options.serviceGeneration),
    verifyPrepare: async (target, parameters, signal, selection) => { await options.resources.verifyReference({ target, selection, reference: parameters.reference }, signal); },
    dispatch: async (record, beforeDispatch, signal) => {
      const result = await options.execute({ target: record.view.target, selection: record.view.selection, parameters: record.outcome.parameters, notAfter: record.expiresAt }, beforeDispatch, signal);
      return { outcome: result.outcome === 'accepted' ? 'accepted' : result.outcome === 'unknown' ? 'unknown' : 'failed', ...(result.code ? { code: result.code } : {}) };
    },
  });
}
