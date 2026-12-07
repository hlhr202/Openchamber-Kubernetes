import { BoundaryError } from '../shared/errors.ts';
import { configDataKeySchema, configFileDeleteParametersSchema, configFileDeleteResponseSchema } from '../shared/config-file-protocol.ts';
import type { ConfigFileDeleteOutcome } from '../shared/config-file-protocol.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type ConfigFileDeleteState = G4ClientState<ConfigFileDeleteOutcome>;

export class ConfigFileDeleteClient extends G4OperationClient<ConfigFileDeleteOutcome> {
  constructor(request: TreeTransport, show: (state: ConfigFileDeleteState) => void) {
    super(request, show, '/v2/operations/config-file-delete', v => configFileDeleteResponseSchema.safeParse(v), 'config-file-delete-exact-key');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, reference: unknown, keyInput: string) {
    return this.prepareBody(target, selection, grant => {
      if (!configDataKeySchema.safeParse(keyInput).success) throw new BoundaryError('INVALID_INPUT');
      const parameters = configFileDeleteParametersSchema.parse({ reference, key: keyInput });
      return { protocol: 2, kind: 'prepare', grant, parameters };
    });
  }
}
