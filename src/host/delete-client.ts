import { BoundaryError } from '../shared/errors.ts';
import { deleteParametersSchema, deleteResponseSchema } from '../shared/delete-protocol.ts';
import type { DeleteOutcome, DeleteParameters } from '../shared/delete-protocol.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type DeleteState = G4ClientState<DeleteOutcome>;

export class DeleteClient extends G4OperationClient<DeleteOutcome> {
  constructor(request: TreeTransport, show: (state: DeleteState) => void) {
    super(request, show, '/v2/operations/delete', v => deleteResponseSchema.safeParse(v));
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, parameters: DeleteParameters) {
    return this.prepareBody(target, selection, grant => {
      if (!deleteParametersSchema.safeParse(parameters).success) throw new BoundaryError('INVALID_INPUT');
      return { protocol: 2, kind: 'prepare', grant, parameters };
    });
  }
}
