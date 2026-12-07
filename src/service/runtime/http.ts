import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getHeapStatistics } from 'node:v8';
import { BoundaryError, isBudgetError } from '../../shared/errors.ts';
import { healthSchema, protocolVersion } from '../../shared/protocol.ts';
import type { ConfigSelection } from '../../shared/configuration.ts';
import { resourceRequestBytes } from '../../shared/resource-protocol.ts';
import { preferenceAppendRequestSchema, preferenceReadRequestSchema } from '../../shared/preference-protocol.ts';
import type { PreferenceRevision } from '../../shared/preference-protocol.ts';
import { contextChoiceRequestSchema } from '../../shared/context-choice-protocol.ts';
import type { createProjectWorkspaces } from '../queries/project-workspaces.ts';
import type { createConfigReader } from '../queries/config-source.ts';
import { parseConfigPageQuery, projectConfigPage } from '../queries/config-page.ts';
import type { ConfigRead } from '../queries/config-page.ts';
import { ReadScheduler } from '../queries/read-scheduler.ts';
import { configRequestBytes, parseConfigReadRequest } from '../queries/config-request.ts';
import type { createResourceGateway } from '../queries/resource-gateway.ts';
import type { createSourcePicker } from '../queries/source-picker.ts';
import { projectContextChoices } from '../queries/context-choices.ts';
import type { createHelmRepositoryReader } from '../queries/helm-repositories.ts';
import type { createHelmVersionReader } from '../queries/helm-version-reader.ts';
import type { createHelmRequirementReader } from '../queries/helm-requirement-reader.ts';
import type { createHelmParameteriseReader } from '../queries/helm-parameterise-reader.ts';
import type { createWorkspaceReader } from '../queries/workspace-reader.ts';
import type { createPreferenceStore } from '../adapters/preference-store.ts';
import type { ConfigurationWriteLock } from '../operations/configuration-lock.ts';
import type { createDeleteOperations } from '../operations/delete.ts';
import type { createNamespaceOperations } from '../operations/namespace.ts';
import type { createNamespaceDeleteOperations } from '../operations/namespace-delete.ts';
import type { createContextOperations } from '../operations/context.ts';
import type { createContextDeleteOperations } from '../operations/context-delete.ts';
import type {
  createHelmRefreshOperations, createHelmInspectOperations, createHelmValuesOperations,
  createHelmDependenciesOperations, createHelmLintOperations, createHelmTemplateOperations,
  createHelmDryRunOperations, createHelmPackageOperations, createHelmDepUpOperations,
  createHelmCreateOperations, createHelmFetchOperations, createHelmConvertOperations,
} from '../operations/helm-ops.ts';
import type { createFileSaveOperations } from '../operations/file-save.ts';
import type { createManifestCreateOperations } from '../operations/manifest-create.ts';
import type { createManifestApplyOperations } from '../operations/manifest-apply.ts';
import type { createScaleOperations } from '../operations/scale.ts';
import type { createCronJobRunOperations } from '../operations/cronjob-run.ts';
import type { createExposeOperations } from '../operations/expose.ts';
import type { createConfigFileDeleteOperations } from '../operations/config-file-delete.ts';
import type { createConfigFileAddOperations } from '../operations/config-file-add.ts';
import type { createFileDeleteOperations } from '../operations/file-delete.ts';
import type { createApplyFileOperations } from '../operations/apply-file.ts';
import type { createImageRunOperations } from '../operations/image-run.ts';
import type { createGitSyncOperations } from '../operations/sync-checkout.ts';
import type { createSessionService } from '../sessions/session-service.ts';
import type { createHelmClusterWriteOperations } from '../operations/helm-cluster-write.ts';
import type { createMergeKubeconfigOperations } from '../operations/merge-kubeconfig.ts';
import type { createClusterOperations } from '../operations/cluster-operations.ts';
import type { createProviderFlowOperations } from '../operations/provider-flows.ts';

declare const __K8S_EXTENSION_VERSION__: string;

const inFlight = { requests: 0, bodyBytes: 0 };
const heapAboveWatermark = () => {
  const stats = getHeapStatistics();
  return stats.heap_size_limit > 0 && stats.used_heap_size > 0.9 * stats.heap_size_limit;
};

function authorized(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(header.slice(7)), expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function respond(response: ServerResponse, status: number, body: unknown): void {
  if (response.destroyed || response.writableEnded) return;
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text) > 512_000) {
    response.writeHead(413, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ error: { code: 'BUDGET_EXCEEDED' } }));
    return;
  }
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(text);
}

async function boundedBody(request: IncomingMessage, signal: AbortSignal, maxBytes = configRequestBytes): Promise<string> {
  const length = request.headers['content-length'];
  if (length && (!/^\d{1,6}$/.test(length) || Number(length) > maxBytes)) throw new BoundaryError('BUDGET_EXCEEDED');
  const chunks: Buffer[] = [];
  let bytes = 0, timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; request.destroy(); }, 5000);
  try {
    for await (const chunk of request) {
      if (signal.aborted) throw new BoundaryError('QUERY_CANCELLED');
      if (!Buffer.isBuffer(chunk)) throw new BoundaryError('INVALID_INPUT');
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new BoundaryError('BUDGET_EXCEEDED');
      inFlight.bodyBytes += chunk.byteLength;
      if (inFlight.bodyBytes > 8 * 1024 * 1024) throw new BoundaryError('BUDGET_EXCEEDED');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch (error) {
    if (error instanceof BoundaryError) throw error;
    throw new BoundaryError(timedOut ? 'QUERY_TIMEOUT' : signal.aborted ? 'QUERY_CANCELLED' : 'INVALID_INPUT');
  } finally { inFlight.bodyBytes -= bytes; clearTimeout(timeout); }
}

async function jsonBody(request: IncomingMessage, signal: AbortSignal, maxBytes = 48_000): Promise<unknown> {
  const text = await boundedBody(request, signal, maxBytes);
  try { return JSON.parse(text) as unknown; } catch { throw new BoundaryError('INVALID_INPUT'); }
}

export interface ServiceHandlerOptions {
  token: string; serviceGeneration: string;
  config: ReturnType<typeof createConfigReader>; resources: ReturnType<typeof createResourceGateway>;
  operations: ReturnType<typeof createDeleteOperations>; namespaces: ReturnType<typeof createNamespaceOperations>;
  namespaceDeletes: ReturnType<typeof createNamespaceDeleteOperations>; contexts: ReturnType<typeof createContextOperations>;
  contextDeletes: ReturnType<typeof createContextDeleteOperations>; preferences: ReturnType<typeof createPreferenceStore>;
  lock: ConfigurationWriteLock; sourcePicker: ReturnType<typeof createSourcePicker>;
  helmRepositories: ReturnType<typeof createHelmRepositoryReader>; helmVersions: ReturnType<typeof createHelmVersionReader>;
  helmRefreshes: ReturnType<typeof createHelmRefreshOperations>; helmInspects: ReturnType<typeof createHelmInspectOperations>;
  helmValues: ReturnType<typeof createHelmValuesOperations>; helmDependencies: ReturnType<typeof createHelmDependenciesOperations>;
  helmLints: ReturnType<typeof createHelmLintOperations>; helmTemplates: ReturnType<typeof createHelmTemplateOperations>;
  helmDryRuns: ReturnType<typeof createHelmDryRunOperations>; helmPackages: ReturnType<typeof createHelmPackageOperations>;
  helmDepUps: ReturnType<typeof createHelmDepUpOperations>; helmCreates: ReturnType<typeof createHelmCreateOperations>;
  helmFetches: ReturnType<typeof createHelmFetchOperations>; helmRequirements: ReturnType<typeof createHelmRequirementReader>;
  helmConverts: ReturnType<typeof createHelmConvertOperations>; helmParameterises: ReturnType<typeof createHelmParameteriseReader>;
  workspace: ReturnType<typeof createWorkspaceReader>; fileSaves: ReturnType<typeof createFileSaveOperations>;
  manifestCreates: ReturnType<typeof createManifestCreateOperations>; manifestApplies: ReturnType<typeof createManifestApplyOperations>;
  scales: ReturnType<typeof createScaleOperations>; cronJobRuns: ReturnType<typeof createCronJobRunOperations>;
  exposes: ReturnType<typeof createExposeOperations>; configFileDeletes: ReturnType<typeof createConfigFileDeleteOperations>;
  configFileAdds: ReturnType<typeof createConfigFileAddOperations>; fileDeletes: ReturnType<typeof createFileDeleteOperations>;
  applyFiles: ReturnType<typeof createApplyFileOperations>; imageRuns: ReturnType<typeof createImageRunOperations>;
  gitSyncs: ReturnType<typeof createGitSyncOperations>; sessionService: ReturnType<typeof createSessionService>;
  helmClusterWrites: ReturnType<typeof createHelmClusterWriteOperations>; mergeKubeconfigs: ReturnType<typeof createMergeKubeconfigOperations>;
  clusterOperations: ReturnType<typeof createClusterOperations>; providerFlows: ReturnType<typeof createProviderFlowOperations>;
  projectWorkspaces?: ReturnType<typeof createProjectWorkspaces>;
}

export function createServiceHandler(options: ServiceHandlerOptions) {
  const reads = new ReadScheduler<ConfigRead>({ concurrency: 2, queued: 16, consumers: 64, timeoutMs: 5000 });
  const preferenceReads = new ReadScheduler<{ kind: 'keys'; keys: string[] } | { kind: 'get'; revision: PreferenceRevision | null }>({ concurrency: 2, queued: 16, consumers: 64, timeoutMs: 5000 });
  const preferenceShutdown = new AbortController();

  type Route = readonly [number, (input: unknown, signal: AbortSignal) => unknown];
  const postRoutes: Readonly<Record<string, Route>> = {
    '/v2/workspaces': [64_000, i => { if (!options.projectWorkspaces) throw new BoundaryError('STATE_UNAVAILABLE'); return options.projectWorkspaces.handle(i); }],
    '/v2/workspace-files/open': [48_000, (i, s) => options.workspace.open(i, s)],
    '/v2/workspace-files/read': [48_000, (i, s) => options.workspace.read(i, s)],
    '/v2/workspace-files/rebind': [48_000, (i, s) => options.workspace.rebind(i, s)],
    '/v2/workspace-files/list': [48_000, (i, s) => options.workspace.list(i, s)],
    '/v2/workspace-files/release': [48_000, i => options.workspace.release(i)],
    '/v2/operations/file-save': [48_000, (i, s) => options.fileSaves.handle(i, s)],
    '/v2/operations/manifest-create': [48_000, (i, s) => options.manifestCreates.handle(i, s)],
    '/v2/operations/manifest-apply': [48_000, (i, s) => options.manifestApplies.handle(i, s)],
    '/v2/operations/scale': [48_000, (i, s) => options.scales.handle(i, s)],
    '/v2/operations/cronjob-run': [48_000, (i, s) => options.cronJobRuns.handle(i, s)],
    '/v2/operations/expose': [48_000, (i, s) => options.exposes.handle(i, s)],
    '/v2/operations/config-file-delete': [48_000, (i, s) => options.configFileDeletes.handle(i, s)],
    '/v2/operations/config-file-add': [48_000, (i, s) => options.configFileAdds.handle(i, s)],
    '/v2/operations/provider-flows': [17_000, (i, s) => options.providerFlows.handle(i, s)],
    '/v2/operations/cluster': [48_000, (i, s) => options.clusterOperations.handle(i, s)],
    '/v2/operations/merge-kubeconfig': [52_000, (i, s) => options.mergeKubeconfigs.handle(i, s)],
    '/v2/operations/helm-cluster-write': [48_000, (i, s) => options.helmClusterWrites.handle(i, s)],
    '/v2/sessions/handle': [48_000, (i, s) => options.sessionService.handle(i, s)],
    '/v2/operations/image-run': [12_000, (i, s) => options.imageRuns.handle(i, s)],
    '/v2/operations/git-sync': [12_000, (i, s) => options.gitSyncs.handle(i, s)],
    '/v2/operations/apply-file': [48_000, (i, s) => options.applyFiles.handle(i, s)],
    '/v2/operations/file-delete': [48_000, (i, s) => options.fileDeletes.handle(i, s)],
    '/v2/operations/delete': [resourceRequestBytes, (i, s) => options.operations.handle(i, s)],
    '/v2/operations/namespace': [resourceRequestBytes, (i, s) => options.namespaces.handle(i, s)],
    '/v2/operations/namespace-delete': [resourceRequestBytes, (i, s) => options.namespaceDeletes.handle(i, s)],
    '/v2/operations/context': [resourceRequestBytes, (i, s) => options.contexts.handle(i, s)],
    '/v2/operations/context-delete': [resourceRequestBytes, (i, s) => options.contextDeletes.handle(i, s)],
    '/v2/manifest-diff/read': [48_000, (i, s) => options.resources.readManifestDiff(i, s)],
    '/v2/helm/version': [2000, (i, s) => options.helmVersions.read(i, s)],
    '/v2/helm/repo-refresh': [2000, (i, s) => options.helmRefreshes.handle(i, s)],
    '/v2/helm/inspect-chart': [2000, (i, s) => options.helmInspects.handle(i, s)],
    '/v2/helm/fetch-values': [2000, (i, s) => options.helmValues.handle(i, s)],
    '/v2/helm/dependencies': [2000, (i, s) => options.helmDependencies.handle(i, s)],
    '/v2/helm/lint': [2000, (i, s) => options.helmLints.handle(i, s)],
    '/v2/helm/template': [2000, (i, s) => options.helmTemplates.handle(i, s)],
    '/v2/helm/dry-run': [2000, (i, s) => options.helmDryRuns.handle(i, s)],
    '/v2/helm/package': [2000, (i, s) => options.helmPackages.handle(i, s)],
    '/v2/helm/dep-up': [2000, (i, s) => options.helmDepUps.handle(i, s)],
    '/v2/helm/create': [2000, (i, s) => options.helmCreates.handle(i, s)],
    '/v2/helm/fetch': [2000, (i, s) => options.helmFetches.handle(i, s)],
    '/v2/helm/requirement': [2000, (i, s) => options.helmRequirements.read(i, s)],
    '/v2/helm/convert-template': [48_000, (i, s) => options.helmConverts.handle(i, s)],
    '/v2/helm/parameterise': [48_000, (i, s) => options.helmParameterises.read(i, s)],
    '/v2/helm/releases/read': [12_000, (i, s) => options.resources.readHelmReleases(i, s)],
    '/v2/helm/repositories/read': [12_000, (i, s) => options.helmRepositories.read(i, s)],
    '/v2/configuration/files': [12_000, (i, s) => options.sourcePicker.read(i, s)],
    '/v2/inspection/read': [resourceRequestBytes, (i, s) => options.resources.readInspection(i, s)],
    '/v2/explain/read': [resourceRequestBytes, (i, s) => options.resources.explain(i, s)],
    '/v2/watch/open': [resourceRequestBytes, (i, s) => options.resources.openWatch(i, s)],
    '/v2/watch/poll': [resourceRequestBytes, (i, s) => options.resources.pollWatch(i, s)],
    '/v2/watch/release': [resourceRequestBytes, i => options.resources.releaseWatch(i)],
    '/v2/logs/follow/open': [resourceRequestBytes, (i, s) => options.resources.openLogFollow(i, s)],
    '/v2/logs/follow/poll': [resourceRequestBytes, (i, s) => options.resources.pollLogFollow(i, s)],
    '/v2/logs/follow/release': [resourceRequestBytes, i => options.resources.releaseLogFollow(i)],
    '/v2/logs/job/open': [resourceRequestBytes, (i, s) => options.resources.openJobLogSelection(i, s)],
    '/v2/logs/job/poll': [resourceRequestBytes, (i, s) => options.resources.pollJobLogSelection(i, s)],
    '/v2/logs/job/release': [resourceRequestBytes, i => options.resources.releaseJobLogSelection(i)],
    '/v2/events/follow/open': [resourceRequestBytes, (i, s) => options.resources.openEventFollow(i, s)],
    '/v2/events/follow/poll': [resourceRequestBytes, (i, s) => options.resources.pollEventFollow(i, s)],
    '/v2/events/follow/release': [resourceRequestBytes, i => options.resources.releaseEventFollow(i)],
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!authorized(request.headers.authorization, options.token)) { respond(response, 401, { error: { code: 'UNAUTHENTICATED' } }); return; }
    if (request.method === 'POST') response.shouldKeepAlive = false;
    if (inFlight.requests >= 64 || heapAboveWatermark()) { respond(response, 429, { error: { code: 'QUERY_LIMIT' } }); return; }
    inFlight.requests++;
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    request.once('aborted', disconnect);
    response.once('close', disconnect);
    if (request.aborted || response.destroyed) controller.abort();
    try {
      if (request.method !== 'GET' && request.method !== 'POST') { respond(response, 400, { error: { code: 'INVALID_INPUT' } }); return; }
      const path = request.url ?? '/';
      if (path.length > 8192 || !path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('#')) throw new BoundaryError('INVALID_INPUT');
      const url = new URL(path, 'http://127.0.0.1');

      if (request.method === 'GET' && !url.search) {
        if (request.headers['transfer-encoding'] || (request.headers['content-length'] && request.headers['content-length'] !== '0')) throw new BoundaryError('INVALID_INPUT');
        if (url.pathname === '/health') {
          respond(response, 200, healthSchema.parse({ protocol: protocolVersion, status: 'ready', serviceGeneration: options.serviceGeneration, version: __K8S_EXTENSION_VERSION__, compatibility: '2.5.1' }));
          return;
        }
        if (url.pathname === '/v2/status/requests') {
          respond(response, 200, { protocol: 2, kind: 'request-diagnostics', serviceGeneration: options.serviceGeneration, ...options.resources.diagnostics() });
          return;
        }
        if (url.pathname === '/v2/status/stop-gate') {
          const summary = (counts: Record<string, number> | undefined) => counts ?? { unavailable: 1 };
          respond(response, 200, {
            protocol: 2, kind: 'stop-gate', serviceGeneration: options.serviceGeneration, at: Date.now(),
            sessions: options.sessionService.gateStatus(),
            writes: {
              applyFile: summary(options.applyFiles.counts?.()), imageRun: summary(options.imageRuns.counts?.()), gitSync: summary(options.gitSyncs.counts?.()),
              helmCluster: summary(options.helmClusterWrites.counts?.()), mergeKubeconfig: summary(options.mergeKubeconfigs.counts?.()),
              cluster: summary(options.clusterOperations.counts?.()), delete: summary(options.operations.counts()),
              namespace: summary(options.namespaces.counts()), namespaceDelete: summary(options.namespaceDeletes.counts()),
              useContext: summary(options.contexts.counts()), contextDelete: summary(options.contextDeletes.counts()),
              manifestCreate: summary(options.manifestCreates.counts()), manifestApply: summary(options.manifestApplies.counts()),
              scale: summary(options.scales.counts()), cronJobRun: summary(options.cronJobRuns.counts()), expose: summary(options.exposes.counts()),
              configFileDelete: summary(options.configFileDeletes.counts()), configFileAdd: summary(options.configFileAdds.counts()),
              fileDelete: summary(options.fileDeletes.counts()), fileSave: summary(options.fileSaves.counts()),
            },
          });
          return;
        }
      }

      if (request.method === 'POST' && !url.search) {
        const route = postRoutes[url.pathname];
        if (route) { respond(response, 200, await route[1](await jsonBody(request, controller.signal, route[0]), controller.signal)); return; }

        if (url.pathname === '/v2/configuration/contexts') {
          const parsed = contextChoiceRequestSchema.safeParse(await jsonBody(request, controller.signal, configRequestBytes));
          if (!parsed.success) throw new BoundaryError('INVALID_INPUT');
          const key = options.config.selectionKey(parsed.data.selection);
          const result = await reads.run([options.serviceGeneration, key], signal => options.config.read(parsed.data.selection, signal), { signal: controller.signal });
          respond(response, 200, projectContextChoices(result, options.serviceGeneration, parsed.data)); return;
        }
        if (url.pathname === '/v2/preferences/read' || url.pathname === '/v2/preferences/append') {
          const body = await jsonBody(request, controller.signal, resourceRequestBytes);
          if (url.pathname === '/v2/preferences/read') {
            const parsed = preferenceReadRequestSchema.safeParse(body);
            if (!parsed.success) throw new BoundaryError('INVALID_INPUT');
            if (parsed.data.serviceGeneration !== options.serviceGeneration) throw new BoundaryError('STALE_TARGET');
            const read = parsed.data;
            const value = await preferenceReads.run([read.serviceGeneration, read.kind, read.kind === 'get' ? read.id : 'all'], async signal => read.kind === 'keys'
              ? { kind: 'keys', keys: await options.preferences.keys(signal) }
              : { kind: 'get', revision: await options.preferences.get(read.id, signal) ?? null }, { signal: controller.signal });
            respond(response, 200, { protocol: 2, serviceGeneration: options.serviceGeneration, ...value }); return;
          }
          const parsed = preferenceAppendRequestSchema.safeParse(body);
          if (!parsed.success) throw new BoundaryError('INVALID_INPUT');
          const value = parsed.data;
          if (value.serviceGeneration !== options.serviceGeneration) throw new BoundaryError('STALE_TARGET');
          const appendSignal = AbortSignal.any([controller.signal, preferenceShutdown.signal]);
          const verify = async () => {
            if (appendSignal.aborted) throw new BoundaryError('QUERY_CANCELLED');
            if (Date.now() >= value.notAfter || value.notAfter > Date.now() + 60_000) throw new BoundaryError('CONFIRMATION_EXPIRED');
            if (value.step === 'active') {
              if (JSON.stringify(value.selection) !== JSON.stringify(value.revision.preferences.active)) throw new BoundaryError('INVALID_INPUT');
              const configuration = await options.config.privateRead(value.selection, value.configIdentity, appendSignal);
              if (configuration.publicRead.status !== 'ready' || configuration.publicRead.sources.missingCount) throw new BoundaryError('CONFIG_NOT_FOUND');
            }
          };
          await options.lock.run(appendSignal, async () => { await verify(); await options.preferences.append(value.revision, value.step, verify, appendSignal); });
          respond(response, 200, { protocol: 2, serviceGeneration: options.serviceGeneration, kind: 'stored', id: value.revision.id }); return;
        }
      }

      const readPriorityAllowed = (url.pathname === '/v2/resources/read' || url.pathname === '/v2/tree/read')
        && (!url.search || url.search === '?priority=background' || url.search === '?priority=manual');
      if (request.method === 'POST' && ['/v2/resources/read', '/v2/tree/read', '/v2/keys/read', '/v2/logs/read', '/v2/events/read', '/v2/documents/read'].includes(url.pathname) && (readPriorityAllowed || !url.search)) {
        const body = await jsonBody(request, controller.signal, resourceRequestBytes);
        const priority = url.searchParams.get('priority') === 'background' ? 'background' : 'manual';
        respond(response, 200, await options.resources.withPriority(priority, () => (url.pathname === '/v2/documents/read' ? options.resources.readDocument(body, controller.signal)
          : url.pathname === '/v2/events/read' ? options.resources.readEvents(body, controller.signal)
          : url.pathname === '/v2/logs/read' ? options.resources.readLogs(body, controller.signal)
          : url.pathname === '/v2/keys/read' ? options.resources.readKey(body, controller.signal)
          : url.pathname === '/v2/tree/read' ? options.resources.readTree(body, controller.signal) : options.resources.read(body, controller.signal))));
        return;
      }

      if ((request.method === 'GET' && url.pathname === '/v2/configuration')
        || (request.method === 'POST' && url.pathname === '/v2/configuration/read' && !url.search)) {
        let selection: ConfigSelection = { mode: 'default' };
        let query: ReturnType<typeof parseConfigPageQuery>;
        if (request.method === 'POST') {
          const body = parseConfigReadRequest(await boundedBody(request, controller.signal));
          selection = body.selection;
          query = { offset: body.page.offset, limit: body.page.limit, ...(body.page.configIdentity !== undefined ? { configIdentity: body.page.configIdentity } : {}) };
        } else query = parseConfigPageQuery(url.searchParams);
        const key = options.config.selectionKey(selection);
        const result = await reads.run([options.serviceGeneration, key], signal => options.config.read(selection, signal), { signal: controller.signal });
        respond(response, 200, projectConfigPage(result, options.serviceGeneration, query));
        return;
      }

      respond(response, 404, { error: { code: 'NOT_FOUND' } });
    } catch (error) {
      const code = error instanceof BoundaryError ? error.code : 'STATE_UNAVAILABLE';
      const status = code === 'QUERY_LIMIT' ? 429 : code === 'QUERY_TIMEOUT' ? 504
        : ['SERVICE_CLOSED', 'CLI_NOT_FOUND', 'CLI_INCOMPATIBLE', 'READ_TRANSPORT_UNAVAILABLE'].includes(code) ? 503
        : isBudgetError(code) ? 413 : code === 'UNAUTHENTICATED' ? 401 : code === 'FORBIDDEN' ? 403
        : code === 'NOT_FOUND' ? 404 : code === 'CONTINUATION_EXPIRED' ? 410
        : ['AUTHENTICATION_UNAVAILABLE', 'AUTH_PLUGIN_NOT_FOUND'].includes(code) ? 412
        : ['STALE_TARGET', 'CONFIG_CHANGED'].includes(code) ? 409 : error instanceof BoundaryError ? 400 : 500;
      respond(response, status, { error: { code } });
    } finally {
      inFlight.requests--;
      request.removeListener('aborted', disconnect);
      response.removeListener('close', disconnect);
    }
  };

  const closables = [
    options.helmParameterises, options.helmConverts, options.helmRequirements, options.helmFetches, options.helmCreates,
    options.helmDepUps, options.helmPackages, options.helmDryRuns, options.helmTemplates, options.helmLints,
    options.helmDependencies, options.helmValues, options.helmInspects, options.helmRefreshes, options.fileDeletes,
    options.applyFiles, options.imageRuns, options.gitSyncs, options.sessionService, options.helmClusterWrites,
    options.mergeKubeconfigs, options.clusterOperations, options.providerFlows, options.configFileAdds,
    options.configFileDeletes, options.exposes, options.cronJobRuns, options.scales, options.manifestApplies,
    options.manifestCreates, options.fileSaves, options.workspace, options.helmVersions, options.helmRepositories,
    options.sourcePicker, options.contextDeletes, options.contexts, options.namespaceDeletes, options.namespaces,
    options.operations, preferenceReads, reads, options.resources,
  ];
  return { handle, close: () => { preferenceShutdown.abort(); for (const c of closables) c.close(); } };
}
