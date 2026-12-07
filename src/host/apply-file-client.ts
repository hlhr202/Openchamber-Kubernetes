import { BoundaryError } from '../shared/errors.ts';
import { applyFileGateResponseSchema } from '../shared/apply-file-protocol.ts';
import type { ApplyFileOutcome } from '../shared/apply-file-protocol.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type ApplyFileState = G4ClientState<ApplyFileOutcome>;

async function applyFileSourceDigest(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export class ApplyFileClient extends G4OperationClient<ApplyFileOutcome> {
  constructor(request: TreeTransport, show: (state: ApplyFileState) => void) {
    super(request, show, '/v2/operations/apply-file', v => applyFileGateResponseSchema.safeParse(v), 'apply-file-exact-documents');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, file: { root: string; path: string; version: string; identity: string; format: 'yaml' | 'json'; proof: string } | undefined, text: string) {
    return this.prepareBody(target, selection, async grant => {
      if (!file) throw new BoundaryError('INVALID_INPUT');
      const sourceDigest = await applyFileSourceDigest(text);
      return { protocol: 2, kind: 'prepare', grant, file: { root: file.root, path: file.path, version: file.version, identity: file.identity, format: file.format }, sourceDigest, fileProof: file.proof };
    });
  }
}
