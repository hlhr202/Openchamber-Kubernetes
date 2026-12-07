import { BoundaryError } from '../shared/errors.ts';
import { cronJobRunParametersSchema, cronJobRunResponseSchema, jobNameSchema, proposedJobName } from '../shared/cronjob-run-protocol.ts';
import type { CronJobRunOutcome } from '../shared/cronjob-run-protocol.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type CronJobRunState = G4ClientState<CronJobRunOutcome>;

export class CronJobRunClient extends G4OperationClient<CronJobRunOutcome> {
  constructor(request: TreeTransport, show: (state: CronJobRunState) => void) {
    super(request, show, '/v2/operations/cronjob-run', v => cronJobRunResponseSchema.safeParse(v), 'cronjob-run-now-exact-origin');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, cronJobName: string, cronNamespace: string, cronUid: string, cronResourceVersion: string, jobNameInput: string) {
    return this.prepareBody(target, selection, grant => {
      const candidate = jobNameInput || proposedJobName(cronJobName, new Date());
      if (!jobNameSchema.safeParse(candidate).success) throw new BoundaryError('INVALID_INPUT');
      const parameters = cronJobRunParametersSchema.parse({
        reference: { type: { group: 'batch', version: 'v1', resource: 'cronjobs', kind: 'CronJob', scope: 'namespace' }, name: cronJobName, namespace: cronNamespace, uid: cronUid, resourceVersion: cronResourceVersion },
        jobName: candidate,
      });
      return { protocol: 2, kind: 'prepare', grant, parameters };
    });
  }
}
