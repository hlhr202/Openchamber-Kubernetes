import { cronJobRunRequestSchema } from '../../shared/cronjob-run-protocol.ts';
import type { CronJobRunParameters, CronJobRunResponse } from '../../shared/cronjob-run-protocol.ts';
import { bindResourceTarget } from '../queries/resource-target.ts';
import type { createConfigReader } from '../queries/config-source.ts';
import type { createResourceGateway } from '../queries/resource-gateway.ts';
import type { ConfigurationWriteLock } from './configuration-lock.ts';
import type { CronJobRunDispatch, CronJobRunResult } from '../adapters/cronjob-run-https.ts';
import { createStandardG4Handler } from './g4-submit.ts';

export function createCronJobRunOperations(options: {
  serviceGeneration: string; config: ReturnType<typeof createConfigReader>; resources: ReturnType<typeof createResourceGateway>;
  execute: (input: CronJobRunDispatch, beforeDispatch: () => void, signal: AbortSignal) => Promise<CronJobRunResult>; lock: ConfigurationWriteLock;
}) {
  return createStandardG4Handler<CronJobRunParameters, CronJobRunResponse>({
    serviceGeneration: options.serviceGeneration, lock: options.lock, step: 'cronjob-run-now',
    parseRequest: input => cronJobRunRequestSchema.parse(input),
    bind: async (target, selection, signal) => bindResourceTarget(target, await options.config.read(selection, signal), options.serviceGeneration),
    verifyPrepare: async (target, parameters, signal, selection) => { await options.resources.verifyReference({ target, selection, reference: parameters.reference }, signal); },
    dispatch: async (record, beforeDispatch, signal) => {
      const result = await options.execute({ target: record.view.target, selection: record.view.selection, parameters: record.outcome.parameters, notAfter: record.expiresAt }, beforeDispatch, signal);
      return { outcome: result.outcome === 'accepted' ? 'accepted' : result.outcome === 'unknown' ? 'unknown' : 'failed', ...(result.code ? { code: result.code } : {}) };
    },
  });
}
