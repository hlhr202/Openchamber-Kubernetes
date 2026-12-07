import { BoundaryError } from '../shared/errors.ts';
import { imageRunGateResponseSchema } from '../shared/image-run-protocol.ts';
import type { ImageRunOutcome } from '../shared/image-run-protocol.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type ImageRunState = G4ClientState<ImageRunOutcome>;

export class ImageRunClient extends G4OperationClient<ImageRunOutcome> {
  constructor(request: TreeTransport, show: (state: ImageRunState) => void) {
    super(request, show, '/v2/operations/image-run', v => imageRunGateResponseSchema.safeParse(v), 'image-run-exact-build-push-pod');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, parameters: { root: string; contextPath: string; version: string; user?: string; image: string; name: string } | undefined) {
    return this.prepareBody(target, selection, grant => {
      if (!parameters) throw new BoundaryError('INVALID_INPUT');
      return { protocol: 2, kind: 'prepare', grant, parameters };
    });
  }
}
