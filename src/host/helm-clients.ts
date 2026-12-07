import { BoundaryError } from '../shared/errors.ts';
import type { ErrorCode } from '../shared/errors.ts';
import { helmRefreshRequestSchema, helmRefreshResponseSchema } from '../shared/helm-refresh-protocol.ts';
import { helmInspectRequestSchema, helmInspectResponseSchema } from '../shared/helm-inspect-protocol.ts';
import { helmValuesRequestSchema, helmValuesResponseSchema } from '../shared/helm-values-protocol.ts';
import { helmDependenciesRequestSchema, helmDependenciesResponseSchema } from '../shared/helm-dependencies-protocol.ts';
import { helmLintRequestSchema, helmLintResponseSchema } from '../shared/helm-lint-protocol.ts';
import { helmTemplateRequestSchema, helmTemplateResponseSchema } from '../shared/helm-template-protocol.ts';
import { helmDryRunRequestSchema, helmDryRunResponseSchema } from '../shared/helm-dryrun-protocol.ts';
import { helmPackageRequestSchema, helmPackageResponseSchema } from '../shared/helm-package-protocol.ts';
import { helmDepUpRequestSchema, helmDepUpResponseSchema } from '../shared/helm-depup-protocol.ts';
import { helmCreateRequestSchema, helmCreateResponseSchema } from '../shared/helm-create-protocol.ts';
import { helmFetchRequestSchema, helmFetchResponseSchema } from '../shared/helm-fetch-protocol.ts';
import { helmRequirementRequestSchema, helmRequirementResponseSchema } from '../shared/helm-requirement-protocol.ts';
import { helmConvertRequestSchema, helmConvertResponseSchema } from '../shared/helm-convert-protocol.ts';
import { helmParameteriseRequestSchema, helmParameteriseResponseSchema } from '../shared/helm-parameterise-protocol.ts';
import type { TreeTransport } from './tree-source.ts';
import { postJson } from './rpc.ts';

class SingleShotClient<State extends { readonly phase: string }> {
  readonly #request: TreeTransport;
  readonly #show: (state: State) => void;
  #busy = false;
  #disposed = false;

  constructor(request: TreeTransport, show: (state: State) => void) {
    this.#request = request;
    this.#show = show;
  }

  protected async execute<Req, Res>(opts: {
    path: string;
    loading: State;
    validate: () => { success: true; data: Req } | { success: false };
    parseResponse: (v: unknown) => { success: true; data: Res } | { success: false };
    onSuccess: (res: Res) => State;
    onError: (code: ErrorCode, req?: Req) => State;
  }): Promise<void> {
    if (this.#disposed || this.#busy) return;
    const parsed = opts.validate();
    if (!parsed.success) { if (!this.#disposed) this.#show(opts.onError('INVALID_INPUT')); return; }
    this.#show(opts.loading);
    this.#busy = true;
    try {
      const res = await postJson(this.#request, opts.path, parsed.data, opts.parseResponse);
      if (!this.#disposed) this.#show(opts.onSuccess(res));
    } catch (error) {
      if (!this.#disposed) this.#show(opts.onError(error instanceof BoundaryError ? error.code : 'STATE_UNAVAILABLE', parsed.data));
    } finally { this.#busy = false; }
  }

  reset() { if (!this.#disposed) this.#show({ phase: 'idle' } as State); }
  dispose() { if (this.#disposed) return; this.reset(); this.#disposed = true; }
}

export type HelmRefreshState = { readonly phase: 'idle' | 'running' | 'done' | 'error'; readonly code?: ErrorCode };
export class HelmRefreshClient extends SingleShotClient<HelmRefreshState> {
  run() {
    return this.execute({
      path: '/v2/helm/repo-refresh', loading: { phase: 'running' },
      validate: () => helmRefreshRequestSchema.safeParse({ protocol: 2, kind: 'run' }),
      parseResponse: v => helmRefreshResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-repo-refresh-unavailable') throw new BoundaryError(r.code); return { phase: 'done' }; },
      onError: code => ({ phase: 'error', code }),
    });
  }
}

export type HelmInspectState = { readonly phase: 'idle' | 'reading' | 'ready' | 'error'; readonly chart?: string; readonly content?: string; readonly code?: ErrorCode };
export class HelmInspectClient extends SingleShotClient<HelmInspectState> {
  inspect(chart: string, version?: string) {
    return this.execute({
      path: '/v2/helm/inspect-chart', loading: { phase: 'reading' },
      validate: () => helmInspectRequestSchema.safeParse({ protocol: 2, kind: 'read', chart, ...(version ? { version } : {}) }),
      parseResponse: v => helmInspectResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-chart-inspect-unavailable') throw new BoundaryError(r.code); return { phase: 'ready', chart: r.chart, content: r.content }; },
      onError: (code, req) => ({ phase: 'error', ...(req ? { chart: req.chart } : {}), code }),
    });
  }
}

export type HelmValuesState = { readonly phase: 'idle' | 'reading' | 'ready' | 'error'; readonly chart?: string; readonly content?: string; readonly code?: ErrorCode };
export class HelmValuesClient extends SingleShotClient<HelmValuesState> {
  fetch(chart: string, version?: string) {
    return this.execute({
      path: '/v2/helm/fetch-values', loading: { phase: 'reading' },
      validate: () => helmValuesRequestSchema.safeParse({ protocol: 2, kind: 'read', chart, ...(version ? { version } : {}) }),
      parseResponse: v => helmValuesResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-values-fetch-unavailable') throw new BoundaryError(r.code); return { phase: 'ready', chart: r.chart, content: r.content }; },
      onError: (code, req) => ({ phase: 'error', ...(req ? { chart: req.chart } : {}), code }),
    });
  }
}

export type HelmDependenciesState = { readonly phase: 'idle' | 'reading' | 'ready' | 'error'; readonly chart?: string; readonly headers?: readonly string[]; readonly rows?: readonly (readonly string[])[]; readonly code?: ErrorCode };
export class HelmDependenciesClient extends SingleShotClient<HelmDependenciesState> {
  list(chart: string, version?: string) {
    return this.execute({
      path: '/v2/helm/dependencies', loading: { phase: 'reading' },
      validate: () => helmDependenciesRequestSchema.safeParse({ protocol: 2, kind: 'read', chart, ...(version ? { version } : {}) }),
      parseResponse: v => helmDependenciesResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-dependencies-unavailable') throw new BoundaryError(r.code); return { phase: 'ready', chart: r.chart, headers: r.headers, rows: r.rows }; },
      onError: (code, req) => ({ phase: 'error', ...(req ? { chart: req.chart } : {}), code }),
    });
  }
}

export type HelmLintState = { readonly phase: 'idle' | 'reading' | 'ready' | 'error'; readonly failed?: boolean; readonly content?: string; readonly code?: ErrorCode };
export class HelmLintClient extends SingleShotClient<HelmLintState> {
  lint(root: string, path: string) {
    return this.execute({
      path: '/v2/helm/lint', loading: { phase: 'reading' },
      validate: () => helmLintRequestSchema.safeParse({ protocol: 2, kind: 'read', root, path }),
      parseResponse: v => helmLintResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-lint-unavailable') throw new BoundaryError(r.code); return { phase: 'ready', failed: r.failed, content: r.content }; },
      onError: code => ({ phase: 'error', code }),
    });
  }
}

export type HelmTemplateState = { readonly phase: 'idle' | 'reading' | 'ready' | 'error'; readonly content?: string; readonly code?: ErrorCode };
export class HelmTemplateClient extends SingleShotClient<HelmTemplateState> {
  render(root: string, path: string) {
    return this.execute({
      path: '/v2/helm/template', loading: { phase: 'reading' },
      validate: () => helmTemplateRequestSchema.safeParse({ protocol: 2, kind: 'read', root, path }),
      parseResponse: v => helmTemplateResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-template-unavailable') throw new BoundaryError(r.code); return { phase: 'ready', content: r.content }; },
      onError: code => ({ phase: 'error', code }),
    });
  }
}

export type HelmDryRunState = { readonly phase: 'idle' | 'reading' | 'ready' | 'error'; readonly syntax?: 'v2' | 'v3' | 'v4' | 'unknown'; readonly content?: string; readonly code?: ErrorCode };
export class HelmDryRunClient extends SingleShotClient<HelmDryRunState> {
  run(root: string, path: string) {
    return this.execute({
      path: '/v2/helm/dry-run', loading: { phase: 'reading' },
      validate: () => helmDryRunRequestSchema.safeParse({ protocol: 2, kind: 'run', root, path }),
      parseResponse: v => helmDryRunResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-dry-run-unavailable') throw new BoundaryError(r.code); return { phase: 'ready', syntax: r.syntax, content: r.content }; },
      onError: code => ({ phase: 'error', code }),
    });
  }
}

export type HelmPackageState = { readonly phase: 'idle' | 'running' | 'done' | 'error'; readonly content?: string; readonly code?: ErrorCode };
export class HelmPackageClient extends SingleShotClient<HelmPackageState> {
  run(root: string, path: string, destinationRoot: string, destinationPath: string) {
    return this.execute({
      path: '/v2/helm/package', loading: { phase: 'running' },
      validate: () => helmPackageRequestSchema.safeParse({ protocol: 2, kind: 'run', root, path, destinationRoot, destinationPath }),
      parseResponse: v => helmPackageResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-package-unavailable') throw new BoundaryError(r.code); return { phase: 'done', content: r.content }; },
      onError: code => ({ phase: 'error', code }),
    });
  }
}

export type HelmDepUpState = { readonly phase: 'idle' | 'running' | 'done' | 'error'; readonly content?: string; readonly code?: ErrorCode };
export class HelmDepUpClient extends SingleShotClient<HelmDepUpState> {
  run(root: string, path: string) {
    return this.execute({
      path: '/v2/helm/dep-up', loading: { phase: 'running' },
      validate: () => helmDepUpRequestSchema.safeParse({ protocol: 2, kind: 'run', root, path }),
      parseResponse: v => helmDepUpResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-dep-up-unavailable') throw new BoundaryError(r.code); return { phase: 'done', content: r.content }; },
      onError: code => ({ phase: 'error', code }),
    });
  }
}

export type HelmCreateState = { readonly phase: 'idle' | 'running' | 'done' | 'error'; readonly name?: string; readonly content?: string; readonly code?: ErrorCode };
export class HelmCreateClient extends SingleShotClient<HelmCreateState> {
  run(root: string, path: string, name: string) {
    return this.execute({
      path: '/v2/helm/create', loading: { phase: 'running' },
      validate: () => helmCreateRequestSchema.safeParse({ protocol: 2, kind: 'run', root, path, name }),
      parseResponse: v => helmCreateResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-chart-create-unavailable') throw new BoundaryError(r.code); return { phase: 'done', name: r.name, content: r.content }; },
      onError: (code, req) => ({ phase: 'error', ...(req ? { name: req.name } : {}), code }),
    });
  }
}

export type HelmFetchState = { readonly phase: 'idle' | 'running' | 'done' | 'error'; readonly chart?: string; readonly content?: string; readonly code?: ErrorCode };
export class HelmFetchClient extends SingleShotClient<HelmFetchState> {
  run(chart: string, version: string | undefined, root: string, path: string) {
    return this.execute({
      path: '/v2/helm/fetch', loading: { phase: 'running' },
      validate: () => helmFetchRequestSchema.safeParse({ protocol: 2, kind: 'run', chart, ...(version ? { version } : {}), root, path }),
      parseResponse: v => helmFetchResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-fetch-unavailable') throw new BoundaryError(r.code); return { phase: 'done', chart: r.chart, content: r.content }; },
      onError: (code, req) => ({ phase: 'error', ...(req ? { chart: req.chart } : {}), code }),
    });
  }
}

export type HelmRequirementState = { readonly phase: 'idle' | 'reading' | 'ready' | 'error'; readonly text?: string; readonly code?: ErrorCode };
export class HelmRequirementClient extends SingleShotClient<HelmRequirementState> {
  lookup(repository: string, chart: string) {
    return this.execute({
      path: '/v2/helm/requirement', loading: { phase: 'reading' },
      validate: () => helmRequirementRequestSchema.safeParse({ protocol: 2, kind: 'read', repository, chart }),
      parseResponse: v => helmRequirementResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-requirement-unavailable') throw new BoundaryError(r.code); return { phase: 'ready', text: r.text }; },
      onError: code => ({ phase: 'error', code }),
    });
  }
}

export type HelmConvertState = { readonly phase: 'idle' | 'running' | 'done' | 'error'; readonly name?: string; readonly code?: ErrorCode };
export class HelmConvertClient extends SingleShotClient<HelmConvertState> {
  run(root: string, path: string, name: string, document: string) {
    return this.execute({
      path: '/v2/helm/convert-template', loading: { phase: 'running' },
      validate: () => helmConvertRequestSchema.safeParse({ protocol: 2, kind: 'run', root, path, name, document }),
      parseResponse: v => helmConvertResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-convert-unavailable') throw new BoundaryError(r.code); return { phase: 'done', name: r.name }; },
      onError: (code, req) => ({ phase: 'error', ...(req ? { name: req.name } : {}), code }),
    });
  }
}

export type HelmParameteriseState = { readonly phase: 'idle' | 'reading' | 'ready' | 'error'; readonly document?: string; readonly entry?: string; readonly code?: ErrorCode };
export class HelmParameteriseClient extends SingleShotClient<HelmParameteriseState> {
  run(template: string, field: string, value: string, document: string) {
    return this.execute({
      path: '/v2/helm/parameterise', loading: { phase: 'reading' },
      validate: () => helmParameteriseRequestSchema.safeParse({ protocol: 2, kind: 'read', template, field, value, document }),
      parseResponse: v => helmParameteriseResponseSchema.safeParse(v),
      onSuccess: r => { if (r.kind === 'helm-parameterised-unavailable') throw new BoundaryError(r.code); return { phase: 'ready', document: r.document, entry: r.entry }; },
      onError: code => ({ phase: 'error', code }),
    });
  }
}
