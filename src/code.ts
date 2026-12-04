import { focusNode } from './actions';
import { countDirectNodes, INDIRECT_GROUP, RANK_GROUP_LABELS } from './ranking';
import { rescanCollection } from './rescan';
import { Resolver } from './resolver';
import type { ScanOutput } from './scanner';
import { scan } from './scanner';
import { SwapApplier } from './swap/applier';
import { SwapSession } from './swap/session';
import type { SwapRequest } from './swap/types';
import type { LibraryGroup, PluginToUi, ScanResult, ScanScope, UiToPlugin } from './types';

figma.showUI(__html__, { width: 480, height: 640, themeColors: true });

const post = (msg: PluginToUi) => figma.ui.postMessage(msg);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

let busy = false;
/** What the last scan covered, so the post-swap re-scan looks at the same nodes. */
let lastScan: { scope: ScanScope; rootIds?: string[] } | null = null;
let session: SwapSession | null = null;
/** Latest scan data; partial re-scans are merged into it. */
let current: { out: ScanOutput; resolver: Resolver; result: ScanResult } | null = null;
/** Mapping edits can arrive faster than previews compute; only the latest one matters. */
let pendingPlan: SwapRequest | null = null;

async function runScan(scope: ScanScope, rootIds?: string[]): Promise<ScanResult | null> {
  const started = Date.now();
  try {
    if (scope === 'all') {
      post({ type: 'progress', phase: 'loading', visited: 0, label: '모든 페이지 불러오는 중' });
    }
    const out = await scan(scope, (visited, label) => post({ type: 'progress', phase: 'scanning', visited, label }), rootIds);

    post({ type: 'progress', phase: 'resolving', visited: out.visited, label: '변수 / 컬렉션 해석 중' });
    const resolver = new Resolver();
    const libraries = await resolver.resolve(out, (done) =>
      post({ type: 'progress', phase: 'resolving', visited: out.visited, label: `참조 ${done}개 정리 중` }),
    );

    lastScan = { scope, rootIds: out.rootIds };
    const result = commit(out, resolver, libraries, { scope, nodesVisited: out.visited, durationMs: Date.now() - started });
    post({ type: 'result', result });
    return result;
  } catch (e) {
    post({ type: 'error', message: message(e) });
    return null;
  }
}

/** Makes a scan (full or merged partial) the current state that swap and re-scan work from. */
function commit(
  out: ScanOutput,
  resolver: Resolver,
  libraries: LibraryGroup[],
  meta: Pick<ScanResult, 'scope' | 'nodesVisited' | 'durationMs'>,
): ScanResult {
  session = new SwapSession({ refs: resolver.refs, nodes: out.nodes });
  const result: ScanResult = {
    ...meta,
    libraries,
    groupLabels: RANK_GROUP_LABELS,
    indirectGroup: INDIRECT_GROUP,
    warnings: [...out.warnings, ...resolver.warnings],
  };
  current = { out, resolver, result };
  return result;
}

async function runCollectionRescan(collectionId: string) {
  if (!current) throw new Error('먼저 스캔하세요.');
  const started = Date.now();
  let name = collectionId;
  for (const lib of current.result.libraries)
    for (const c of lib.collections) if (c.collectionId === collectionId) name = c.collectionName;

  const r = await rescanCollection(current.out, current.resolver.refs, collectionId);
  const result = commit(r.out, r.resolver, r.libraries, {
    scope: current.result.scope,
    nodesVisited: current.result.nodesVisited,
    durationMs: Date.now() - started,
  });
  post({ type: 'rescan-result', result, collectionId, before: r.before, after: r.after });
  figma.notify(`"${name}" 재스캔: ${r.before} → ${r.after} nodes`);
}

async function runSwap(request: SwapRequest) {
  if (!session || !lastScan) throw new Error('먼저 스캔하세요.');
  const prepared = await session.prepare(request);
  if (prepared.plan.ops.length === 0) throw new Error('적용할 바인딩이 없습니다.');

  const report = await new SwapApplier(prepared).run((done, total) => post({ type: 'swap-progress', done, total }));

  const rescan = await runScan(lastScan.scope, lastScan.rootIds);
  const remainingNodes = rescan && current ? countDirectNodes(current.resolver.refs, request.sourceCollectionId) : 0;
  post({ type: 'swap-report', report: { ...report, remainingNodes } });
}

/** Runs one long task at a time; swap errors go to the swap panel, scan errors to the main view. */
async function exclusive(task: () => Promise<unknown>, swapErrors: boolean) {
  if (busy) {
    const message = '다른 작업이 진행 중입니다. 끝난 뒤 다시 시도하세요.';
    post(swapErrors ? { type: 'swap-error', message } : { type: 'error', message });
    return;
  }
  busy = true;
  try {
    await task();
  } catch (e) {
    post(swapErrors ? { type: 'swap-error', message: message(e) } : { type: 'error', message: message(e) });
  } finally {
    busy = false;
    if (pendingPlan) void drainPlan();
  }
}

async function drainPlan() {
  const request = pendingPlan;
  if (!request || busy) return;
  pendingPlan = null;
  await exclusive(async () => {
    if (!session) throw new Error('먼저 스캔하세요.');
    post({ type: 'swap-preview', preview: (await session.prepare(request)).preview });
  }, true);
}

figma.ui.onmessage = async (msg: UiToPlugin) => {
  switch (msg.type) {
    case 'scan':
      await exclusive(() => runScan(msg.scope), false);
      break;
    case 'focus-node':
      await focusNode(msg.nodeId);
      break;
    case 'notify':
      figma.notify(msg.message);
      break;
    case 'rescan-collection':
      await exclusive(() => runCollectionRescan(msg.collectionId), false);
      break;
    case 'swap-open':
      await exclusive(async () => {
        if (!session) throw new Error('먼저 스캔하세요.');
        post({ type: 'swap-source', source: await session.open(msg.collectionId) });
      }, true);
      break;
    case 'swap-plan':
      pendingPlan = msg.request;
      await drainPlan();
      break;
    case 'swap-apply':
      await exclusive(() => runSwap(msg.request), true);
      break;
  }
};
