import { helmWriteResponseSchema } from '../shared/helm-release-protocol.ts';
import type { HelmWriteOutcome, HelmWriteParameters } from '../shared/helm-release-protocol.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type HelmWriteState = G4ClientState<HelmWriteOutcome>;

export class HelmWriteClient extends G4OperationClient<HelmWriteOutcome> {
  constructor(request: TreeTransport, show: (state: HelmWriteState) => void) {
    super(request, show, '/v2/operations/helm-cluster-write', v => helmWriteResponseSchema.safeParse(v), 'helm-cluster-write-exact-release');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, parameters: HelmWriteParameters) {
    return this.prepareBody(target, selection, grant => ({ protocol: 2, kind: 'prepare', grant, parameters }));
  }
}
