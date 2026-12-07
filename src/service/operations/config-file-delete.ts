import { configFileDeleteRequestSchema } from '../../shared/config-file-protocol.ts';
import type { ConfigFileDeleteParameters, ConfigFileDeleteResponse } from '../../shared/config-file-protocol.ts';
import { bindResourceTarget } from '../queries/resource-target.ts';
import type { createConfigReader } from '../queries/config-source.ts';
import type { createResourceGateway } from '../queries/resource-gateway.ts';
import type { ConfigurationWriteLock } from './configuration-lock.ts';
import type { ConfigFileDeleteDispatch, ConfigFileDeleteResult } from '../adapters/config-file-delete-https.ts';
import { createStandardG4Handler } from './g4-submit.ts';

export function createConfigFileDeleteOperations(options: {
  serviceGeneration: string; config: ReturnType<typeof createConfigReader>; resources: ReturnType<typeof createResourceGateway>;
  execute: (input: ConfigFileDeleteDispatch, beforeDispatch: () => void, signal: AbortSignal) => Promise<ConfigFileDeleteResult>; lock: ConfigurationWriteLock;
}) {
  return createStandardG4Handler<ConfigFileDeleteParameters, ConfigFileDeleteResponse>({
    serviceGeneration: options.serviceGeneration, lock: options.lock, step: 'config-file-delete',
    parseRequest: input => configFileDeleteRequestSchema.parse(input),
    bind: async (target, selection, signal) => bindResourceTarget(target, await options.config.read(selection, signal), options.serviceGeneration),
    verifyPrepare: async (target, parameters, signal, selection) => { await options.resources.verifyReference({ target, selection, reference: parameters.reference }, signal); },
    dispatch: async (record, beforeDispatch, signal) => {
      const result = await options.execute({ target: record.view.target, selection: record.view.selection, parameters: record.outcome.parameters, notAfter: record.expiresAt }, beforeDispatch, signal);
      return { outcome: result.outcome === 'accepted' ? 'accepted' : result.outcome === 'unknown' ? 'unknown' : 'failed', ...(result.code ? { code: result.code } : {}) };
    },
  });
}
