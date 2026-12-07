import { BoundaryError } from '../shared/errors.ts';
import { gitSyncGateResponseSchema } from '../shared/git-sync-protocol.ts';
import type { GitSyncOutcome } from '../shared/git-sync-protocol.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type GitSyncState = G4ClientState<GitSyncOutcome>;

export class GitSyncClient extends G4OperationClient<GitSyncOutcome> {
  constructor(request: TreeTransport, show: (state: GitSyncState) => void) {
    super(request, show, '/v2/operations/git-sync', v => gitSyncGateResponseSchema.safeParse(v), 'git-sync-exact-checkout');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, parameters: { root: string; path: string; image: string; commitId: string } | undefined) {
    return this.prepareBody(target, selection, grant => {
      if (!parameters) throw new BoundaryError('INVALID_INPUT');
      return { protocol: 2, kind: 'prepare', grant, parameters: { root: parameters.root, path: parameters.path, image: parameters.image, commitId: parameters.commitId, whenCreated: null } };
    });
  }
}
