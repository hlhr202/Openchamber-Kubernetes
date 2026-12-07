import { BoundaryError } from '../shared/errors.ts';
import { exposeParametersSchema, exposeResponseSchema, parseExposePortInput } from '../shared/expose-protocol.ts';
import type { ExposeOutcome } from '../shared/expose-protocol.ts';
import type { ConfigSelection } from '../shared/configuration.ts';
import type { TargetIdentity } from '../shared/identity.ts';
import type { TreeTransport } from './tree-source.ts';
import { G4OperationClient } from './g4-client.ts';
import type { G4ClientState } from './g4-client.ts';

export type ExposeState = G4ClientState<ExposeOutcome>;

export class ExposeClient extends G4OperationClient<ExposeOutcome> {
  constructor(request: TreeTransport, show: (state: ExposeState) => void) {
    super(request, show, '/v2/operations/expose', v => exposeResponseSchema.safeParse(v), 'expose-exact-origin');
  }
  prepare(target: TargetIdentity | undefined, selection: ConfigSelection, reference: unknown, fields: { name: string; port: string; targetPort: string; type: string; protocol: string }) {
    return this.prepareBody(target, selection, grant => {
      const port = fields.port ? parseExposePortInput(fields.port) : undefined;
      const targetPort = fields.targetPort ? parseExposePortInput(fields.targetPort) : undefined;
      if ((fields.port && port === undefined) || (fields.targetPort && targetPort === undefined)) throw new BoundaryError('INVALID_INPUT');
      const type = fields.type === 'ClusterIP' || fields.type === 'NodePort' || fields.type === 'LoadBalancer' ? fields.type : undefined;
      const protocol = fields.protocol === 'TCP' || fields.protocol === 'UDP' || fields.protocol === 'SCTP' ? fields.protocol : undefined;
      const base = exposeParametersSchema.shape.reference.safeParse(reference);
      if (!base.success) throw new BoundaryError('INVALID_INPUT');
      const parameters = exposeParametersSchema.parse({
        reference: base.data, name: fields.name || base.data.name,
        ...(port !== undefined ? { port } : {}), ...(targetPort !== undefined ? { targetPort } : {}),
        ...(type ? { type } : {}), ...(protocol ? { protocol } : {}),
      });
      return { protocol: 2, kind: 'prepare', grant, parameters };
    });
  }
}
