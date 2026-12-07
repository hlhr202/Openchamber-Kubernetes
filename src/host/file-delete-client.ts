import { BoundaryError } from '../shared/errors.ts';
import { fileDeleteParametersSchema, fileDeleteResponseSchema } from '../shared/file-delete-protocol.ts';
import type { FileDeleteOutcome } from '../shared/file-delete-protocol.ts';
import { saveContentSnapshot } from '../shared/save-content.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type FileDeleteState = G4ClientState<FileDeleteOutcome>;

export class FileDeleteClient extends G4OperationClient<FileDeleteOutcome> {
  constructor(request: TreeTransport, show: (state: FileDeleteState) => void) {
    super(request, show, '/v2/operations/file-delete', v => fileDeleteResponseSchema.safeParse(v), 'file-delete-exact-pinned-object');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, file: { root: string; path: string; version: string; identity: string; proof: string } | undefined, text: string) {
    return this.prepareBody(target, selection, grant => {
      if (!file) throw new BoundaryError('INVALID_INPUT');
      const snapshot = saveContentSnapshot(text);
      if (snapshot.digest !== file.identity) throw new BoundaryError('CONFLICT');
      const parameters = fileDeleteParametersSchema.parse({ file: { root: file.root, path: file.path, version: file.version, identity: file.identity, format: file.path.endsWith('.json') ? 'json' : 'yaml' }, sourceDigest: file.identity });
      return { protocol: 2, kind: 'prepare', grant, parameters, fileProof: file.proof };
    });
  }
}
