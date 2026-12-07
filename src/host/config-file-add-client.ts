import { BoundaryError } from '../shared/errors.ts';
import { configDataKeySchema } from '../shared/config-file-protocol.ts';
import { configFileAddParametersSchema, configFileAddResponseSchema } from '../shared/config-file-add-protocol.ts';
import type { ConfigFileAddOutcome } from '../shared/config-file-add-protocol.ts';
import { saveContentSnapshot } from '../shared/save-content.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type ConfigFileAddState = G4ClientState<ConfigFileAddOutcome>;

export class ConfigFileAddClient extends G4OperationClient<ConfigFileAddOutcome> {
  constructor(request: TreeTransport, show: (state: ConfigFileAddState) => void) {
    super(request, show, '/v2/operations/config-file-add', v => configFileAddResponseSchema.safeParse(v), 'config-file-add-exact-key');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, reference: unknown, keyInput: string, file: { root: string; path: string; version: string; identity: string; format: 'yaml' | 'json'; proof: string } | undefined, text: string) {
    return this.prepareBody(target, selection, grant => {
      if (!file || !configDataKeySchema.safeParse(keyInput).success) throw new BoundaryError('INVALID_INPUT');
      const snapshot = saveContentSnapshot(text);
      if (snapshot.digest !== file.identity) throw new BoundaryError('CONFLICT');
      const parameters = configFileAddParametersSchema.parse({ reference, key: keyInput, file: { root: file.root, path: file.path, version: file.version, identity: file.identity, format: file.format }, sourceDigest: file.identity });
      return { protocol: 2, kind: 'prepare', grant, parameters, fileProof: file.proof };
    });
  }
}
