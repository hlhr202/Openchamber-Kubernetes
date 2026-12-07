import { BoundaryError } from '../shared/errors.ts';
import { scaleParametersSchema, scaleResponseSchema, parseScaleReplicasInput } from '../shared/scale-protocol.ts';
import type { ScaleOutcome } from '../shared/scale-protocol.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type ScaleState = G4ClientState<ScaleOutcome>;

export class ScaleClient extends G4OperationClient<ScaleOutcome> {
  constructor(request: TreeTransport, show: (state: ScaleState) => void) {
    super(request, show, '/v2/operations/scale', v => scaleResponseSchema.safeParse(v), 'scale-exact-target-replicas');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, reference: unknown, replicasInput: string) {
    return this.prepareBody(target, selection, grant => {
      const replicas = parseScaleReplicasInput(replicasInput);
      if (replicas === undefined) throw new BoundaryError('INVALID_INPUT');
      const parameters = scaleParametersSchema.parse({ reference, replicas });
      return { protocol: 2, kind: 'prepare', grant, parameters };
    });
  }
}
