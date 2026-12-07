import { BoundaryError } from '../../shared/errors.ts';
import type { ErrorCode } from '../../shared/errors.ts';
import type { HelmRepositorySource } from '../../shared/helm-repository-protocol.ts';
import type { HelmSyntax } from '../../shared/helm-version-protocol.ts';
import { helmRefreshRequestSchema, refreshFailureCode } from '../../shared/helm-refresh-protocol.ts';
import type { HelmRefreshResponse } from '../../shared/helm-refresh-protocol.ts';
import { helmInspectRequestSchema, inspectFailureCode } from '../../shared/helm-inspect-protocol.ts';
import type { HelmInspectResponse } from '../../shared/helm-inspect-protocol.ts';
import { helmValuesRequestSchema, valuesFailureCode } from '../../shared/helm-values-protocol.ts';
import type { HelmValuesResponse } from '../../shared/helm-values-protocol.ts';
import { helmDependenciesRequestSchema, parseDependencyTable, dependenciesFailureCode } from '../../shared/helm-dependencies-protocol.ts';
import type { HelmDependenciesResponse } from '../../shared/helm-dependencies-protocol.ts';
import { helmLintRequestSchema, lintFailureCode } from '../../shared/helm-lint-protocol.ts';
import type { HelmLintResponse } from '../../shared/helm-lint-protocol.ts';
import { helmTemplateRequestSchema, templateFailureCode } from '../../shared/helm-template-protocol.ts';
import type { HelmTemplateResponse } from '../../shared/helm-template-protocol.ts';
import { helmDryRunRequestSchema, dryRunFailureCode } from '../../shared/helm-dryrun-protocol.ts';
import type { HelmDryRunResponse } from '../../shared/helm-dryrun-protocol.ts';
import { helmPackageRequestSchema, packageFailureCode } from '../../shared/helm-package-protocol.ts';
import type { HelmPackageResponse } from '../../shared/helm-package-protocol.ts';
import { helmDepUpRequestSchema, depUpFailureCode } from '../../shared/helm-depup-protocol.ts';
import type { HelmDepUpResponse } from '../../shared/helm-depup-protocol.ts';
import { helmCreateRequestSchema, createFailureCode } from '../../shared/helm-create-protocol.ts';
import type { HelmCreateResponse } from '../../shared/helm-create-protocol.ts';
import { helmFetchRequestSchema, fetchFailureCode } from '../../shared/helm-fetch-protocol.ts';
import type { HelmFetchResponse } from '../../shared/helm-fetch-protocol.ts';
import { helmConvertRequestSchema, convertFailureCode } from '../../shared/helm-convert-protocol.ts';
import type { HelmConvertResponse } from '../../shared/helm-convert-protocol.ts';
import { convertToTemplateText } from '../../parsing/helm-template-transform.ts';
import type { HelmRefreshRun } from '../adapters/helm-repo-refresh-cli.ts';
import type { HelmInspectRun } from '../adapters/helm-inspect-cli.ts';
import type { HelmValuesRun } from '../adapters/helm-values-cli.ts';
import type { HelmDependenciesRun } from '../adapters/helm-dependencies-cli.ts';
import type { HelmLintRun } from '../adapters/helm-lint-cli.ts';
import type { HelmTemplateRun } from '../adapters/helm-template-cli.ts';
import type { HelmDryRunRun } from '../adapters/helm-dryrun-cli.ts';
import type { HelmPackageRun } from '../adapters/helm-package-cli.ts';
import type { HelmDepUpRun } from '../adapters/helm-depup-cli.ts';
import type { HelmCreateRun } from '../adapters/helm-create-cli.ts';
import type { HelmFetchRun } from '../adapters/helm-fetch-cli.ts';
import type { HelmTemplateWriteRun } from '../adapters/helm-template-write.ts';

function singleShot<Req, Res>(opts: {
  parse: (input: unknown) => { success: true; data: Req } | { success: false };
  deadlineMs?: number;
  run: (data: Req, signal: AbortSignal, outerSignal: AbortSignal) => Promise<Res>;
  onError: (error: unknown, aborted: boolean) => Res;
}) {
  let running = false, closed = false;
  return {
    async handle(input: unknown, signal: AbortSignal): Promise<Res> {
      if (closed) throw new BoundaryError('SERVICE_CLOSED');
      const parsed = opts.parse(input);
      if (!parsed.success) throw new BoundaryError('INVALID_INPUT');
      if (signal.aborted) throw new BoundaryError('QUERY_CANCELLED');
      if (running) throw new BoundaryError('QUERY_LIMIT');
      running = true;
      const controller = new AbortController();
      const deadline = opts.deadlineMs ? setTimeout(() => controller.abort(), opts.deadlineMs) : undefined;
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      try { return await opts.run(parsed.data, opts.deadlineMs ? controller.signal : signal, signal); }
      catch (error) { return opts.onError(error, signal.aborted); }
      finally { signal.removeEventListener('abort', abort); if (deadline) clearTimeout(deadline); running = false; }
    },
    close() { closed = true; },
  };
}

const requireDefaults = (defaults?: () => HelmRepositorySource) => {
  if (!defaults) throw new BoundaryError('INVALID_INPUT');
  return defaults();
};
const fail = <K extends string>(kind: K, codeFn: (e: unknown) => ErrorCode) =>
  (error: unknown, aborted: boolean) => ({ protocol: 2 as const, kind, code: (aborted ? 'QUERY_CANCELLED' : codeFn(error)) as ErrorCode });

export const createHelmRefreshOperations = (o: { run: HelmRefreshRun; defaults?: () => HelmRepositorySource }) =>
  singleShot<ReturnType<typeof helmRefreshRequestSchema.parse>, HelmRefreshResponse>({
    parse: i => helmRefreshRequestSchema.safeParse(i),
    run: async (_d, s) => { await o.run(requireDefaults(o.defaults), s); return { protocol: 2, kind: 'helm-repo-refreshed' }; },
    onError: (e) => ({ protocol: 2, kind: 'helm-repo-refresh-unavailable', code: refreshFailureCode(e) }),
  });

export const createHelmInspectOperations = (o: { run: HelmInspectRun; defaults?: () => HelmRepositorySource; syntax: (s: AbortSignal) => Promise<HelmSyntax> }) =>
  singleShot<ReturnType<typeof helmInspectRequestSchema.parse>, HelmInspectResponse>({
    parse: i => helmInspectRequestSchema.safeParse(i), deadlineMs: 30_000,
    run: async (d, s, outer) => {
      const source = requireDefaults(o.defaults), syntax = await o.syntax(outer);
      const content = await o.run({ syntax, chart: d.chart, ...(d.version ? { version: d.version } : {}), source }, s);
      return { protocol: 2, kind: 'helm-chart-inspected', chart: d.chart, ...(d.version ? { version: d.version } : {}), content };
    },
    onError: fail('helm-chart-inspect-unavailable', inspectFailureCode),
  });

export const createHelmValuesOperations = (o: { run: HelmValuesRun; defaults?: () => HelmRepositorySource }) =>
  singleShot<ReturnType<typeof helmValuesRequestSchema.parse>, HelmValuesResponse>({
    parse: i => helmValuesRequestSchema.safeParse(i), deadlineMs: 30_000,
    run: async (d, s) => {
      const content = await o.run({ chart: d.chart, ...(d.version ? { version: d.version } : {}), source: requireDefaults(o.defaults) }, s);
      return { protocol: 2, kind: 'helm-values-fetched', chart: d.chart, ...(d.version ? { version: d.version } : {}), content };
    },
    onError: fail('helm-values-fetch-unavailable', valuesFailureCode),
  });

export const createHelmDependenciesOperations = (o: { run: HelmDependenciesRun; defaults?: () => HelmRepositorySource }) =>
  singleShot<ReturnType<typeof helmDependenciesRequestSchema.parse>, HelmDependenciesResponse>({
    parse: i => helmDependenciesRequestSchema.safeParse(i), deadlineMs: 30_000,
    run: async (d, s) => {
      const stdout = await o.run({ chart: d.chart, ...(d.version ? { version: d.version } : {}), source: requireDefaults(o.defaults) }, s);
      const table = parseDependencyTable(stdout);
      return { protocol: 2, kind: 'helm-dependencies', chart: d.chart, ...(d.version ? { version: d.version } : {}), headers: [...table.headers], rows: table.rows.map(r => [...r]) };
    },
    onError: fail('helm-dependencies-unavailable', dependenciesFailureCode),
  });

export const createHelmLintOperations = (o: { run: HelmLintRun; defaults?: () => HelmRepositorySource }) =>
  singleShot<ReturnType<typeof helmLintRequestSchema.parse>, HelmLintResponse>({
    parse: i => helmLintRequestSchema.safeParse(i), deadlineMs: 30_000,
    run: async (d, s) => {
      const result = await o.run({ root: d.root, path: d.path, source: requireDefaults(o.defaults) }, s);
      return { protocol: 2, kind: 'helm-linted', root: d.root, path: d.path, failed: result.failed, content: result.stdout };
    },
    onError: fail('helm-lint-unavailable', lintFailureCode),
  });

export const createHelmTemplateOperations = (o: { run: HelmTemplateRun; defaults?: () => HelmRepositorySource }) =>
  singleShot<ReturnType<typeof helmTemplateRequestSchema.parse>, HelmTemplateResponse>({
    parse: i => helmTemplateRequestSchema.safeParse(i), deadlineMs: 30_000,
    run: async (d, s) => {
      const content = await o.run({ root: d.root, path: d.path, source: requireDefaults(o.defaults) }, s);
      return { protocol: 2, kind: 'helm-templated', root: d.root, path: d.path, content };
    },
    onError: fail('helm-template-unavailable', templateFailureCode),
  });

export const createHelmDryRunOperations = (o: { run: HelmDryRunRun; defaults?: () => HelmRepositorySource; syntax: (s: AbortSignal) => Promise<HelmSyntax> }) =>
  singleShot<ReturnType<typeof helmDryRunRequestSchema.parse>, HelmDryRunResponse>({
    parse: i => helmDryRunRequestSchema.safeParse(i), deadlineMs: 30_000,
    run: async (d, s, outer) => {
      const source = requireDefaults(o.defaults), syntax = await o.syntax(outer);
      const content = await o.run({ syntax, root: d.root, path: d.path, source }, s);
      return { protocol: 2, kind: 'helm-dry-ran', root: d.root, path: d.path, syntax, content };
    },
    onError: fail('helm-dry-run-unavailable', dryRunFailureCode),
  });

export const createHelmPackageOperations = (o: { run: HelmPackageRun; defaults?: () => HelmRepositorySource }) =>
  singleShot<ReturnType<typeof helmPackageRequestSchema.parse>, HelmPackageResponse>({
    parse: i => helmPackageRequestSchema.safeParse(i), deadlineMs: 30_000,
    run: async (d, s) => {
      const content = await o.run({ root: d.root, path: d.path, destinationRoot: d.destinationRoot, destinationPath: d.destinationPath, source: requireDefaults(o.defaults) }, s);
      return { protocol: 2, kind: 'helm-packaged', root: d.root, path: d.path, destinationRoot: d.destinationRoot, destinationPath: d.destinationPath, content };
    },
    onError: fail('helm-package-unavailable', packageFailureCode),
  });

export const createHelmDepUpOperations = (o: { run: HelmDepUpRun; defaults?: () => HelmRepositorySource }) =>
  singleShot<ReturnType<typeof helmDepUpRequestSchema.parse>, HelmDepUpResponse>({
    parse: i => helmDepUpRequestSchema.safeParse(i), deadlineMs: 60_000,
    run: async (d, s) => {
      const content = await o.run({ root: d.root, path: d.path, source: requireDefaults(o.defaults) }, s);
      return { protocol: 2, kind: 'helm-dep-updated', root: d.root, path: d.path, content };
    },
    onError: fail('helm-dep-up-unavailable', depUpFailureCode),
  });

export const createHelmCreateOperations = (o: { run: HelmCreateRun; defaults?: () => HelmRepositorySource }) =>
  singleShot<ReturnType<typeof helmCreateRequestSchema.parse>, HelmCreateResponse>({
    parse: i => helmCreateRequestSchema.safeParse(i), deadlineMs: 30_000,
    run: async (d, s) => {
      const content = await o.run({ root: d.root, path: d.path, name: d.name, source: requireDefaults(o.defaults) }, s);
      return { protocol: 2, kind: 'helm-chart-created', root: d.root, path: d.path, name: d.name, content };
    },
    onError: fail('helm-chart-create-unavailable', createFailureCode),
  });

export const createHelmFetchOperations = (o: { run: HelmFetchRun; defaults?: () => HelmRepositorySource }) =>
  singleShot<ReturnType<typeof helmFetchRequestSchema.parse>, HelmFetchResponse>({
    parse: i => helmFetchRequestSchema.safeParse(i), deadlineMs: 60_000,
    run: async (d, s) => {
      const content = await o.run({ chart: d.chart, ...(d.version ? { version: d.version } : {}), root: d.root, path: d.path, source: requireDefaults(o.defaults) }, s);
      return { protocol: 2, kind: 'helm-fetched', chart: d.chart, ...(d.version ? { version: d.version } : {}), root: d.root, path: d.path, content };
    },
    onError: fail('helm-fetch-unavailable', fetchFailureCode),
  });

export const createHelmConvertOperations = (o: { run: HelmTemplateWriteRun }) =>
  singleShot<ReturnType<typeof helmConvertRequestSchema.parse>, HelmConvertResponse>({
    parse: i => helmConvertRequestSchema.safeParse(i), deadlineMs: 30_000,
    run: async (d, s) => {
      const text = convertToTemplateText(d.document);
      await o.run({ root: d.root, path: d.path, name: d.name, text }, s);
      return { protocol: 2, kind: 'helm-template-written', root: d.root, path: d.path, name: d.name };
    },
    onError: fail('helm-convert-unavailable', convertFailureCode),
  });
