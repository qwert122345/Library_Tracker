// Variable swap: matcher + planner (via SwapSession.prepare) and applier against a fake `figma`.
// Run with: npm test
import assert from 'node:assert/strict';
import { Resolver } from '../src/resolver';
import { scan } from '../src/scanner';
import { SwapApplier } from '../src/swap/applier';
import { planSwap } from '../src/swap/planner';
import { SwapSession } from '../src/swap/session';
import type { SwapRequest } from '../src/swap/types';
import { UNBIND_KEY } from '../src/swap/types';

const A = (id: string) => ({ type: 'VARIABLE_ALIAS', id });
const solid = (varId: string) => ({ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, boundVariables: { color: A(varId) } });

const allNodes = new Map<string, any>();
function node(props: any): any {
  const n: any = {
    visible: true, boundVariables: {}, explicitVariableModes: {}, children: [],
    setBoundVariable(field: string, v: any) {
      const b = { ...this.boundVariables, [field]: v && A(v.id) };
      if (!v) delete b[field];
      this.boundVariables = b;
    },
    async setFillsAsync(p: any[]) { this.fills = p; },
    async setStrokesAsync(p: any[]) { this.strokes = p; },
    setExplicitVariableModeForCollection(c: any, modeId: string) { this.explicitVariableModes = { ...this.explicitVariableModes, [c.id]: modeId }; },
    clearExplicitVariableModeForCollection(c: any) { const m = { ...this.explicitVariableModes }; delete m[c.id]; this.explicitVariableModes = m; },
    ...props,
  };
  allNodes.set(n.id, n);
  n.children.forEach((c: any) => (c.parent = n));
  return n;
}

// Source = old library collection "c-old"; target = library collection key "k-new" (imported as "c-new").
const page = node({
  id: '0:1', name: 'Page 1', type: 'PAGE',
  explicitVariableModes: { 'c-old': 'm-light', 'c-new': 'n-dark' }, // conflict → keep target Dark
  children: [
    node({
      id: 'card', name: 'Card', type: 'FRAME',
      fills: [solid('o-bg')],
      boundVariables: { cornerRadius: A('o-radius'), itemSpacing: A('o-size') },
      explicitVariableModes: { 'c-old': 'm-dark' },
    }),
    node({ id: 'ghost', name: 'Ghost', type: 'RECTANGLE', visible: false, fills: [solid('o-text')] }),
    node({
      id: 'btn', name: 'Btn', type: 'INSTANCE', fills: [solid('o-bg')],
      children: [node({ id: 'inner', name: 'Inner', type: 'RECTANGLE', fills: [solid('o-bg')] })],
    }),
    node({ id: 'styled', name: 'Styled', type: 'RECTANGLE', fills: [], fillStyleId: 's1' }),
  ],
});
page.parent = null;

const variables: Record<string, any> = {
  'o-bg': { name: 'color/bg/primary', resolvedType: 'COLOR', variableCollectionId: 'c-old', valuesByMode: {} },
  'o-size': { name: 'size/base', resolvedType: 'FLOAT', variableCollectionId: 'c-old', valuesByMode: {} },
  'o-text': { name: 'color/text', resolvedType: 'COLOR', variableCollectionId: 'c-old', valuesByMode: {} },
  'o-radius': { name: 'radius/md', resolvedType: 'FLOAT', variableCollectionId: 'c-old', valuesByMode: {} },
  'l-bg': { id: 'l-bg', key: 'lk-bg', name: 'color/bg/primary', resolvedType: 'COLOR', variableCollectionId: 'c-local', valuesByMode: {} },
};
const collections: Record<string, any> = {
  'c-old': { id: 'c-old', name: 'UI theme', remote: true, key: 'k-old', modes: [{ modeId: 'm-light', name: 'Light' }, { modeId: 'm-dark', name: 'Dark' }] },
  'c-new': { id: 'c-new', name: 'UI theme', remote: true, key: 'k-new', modes: [{ modeId: 'n-light', name: 'light' }, { modeId: 'n-dark', name: 'Dark' }] },
  // Local collection of the open file: never listed by teamLibrary.
  'c-local': { id: 'c-local', name: 'RD/REF', remote: false, key: 'k-local', variableIds: ['l-bg'], modes: [{ modeId: 'l-dark', name: 'Dark' }] },
};
const targetVars = [
  { key: 't-bg', name: 'color/bg/primary', resolvedType: 'COLOR' },
  { key: 't-size', name: 'size/base', resolvedType: 'STRING' }, // same name, other type
  { key: 't-fg', name: 'color/fg', resolvedType: 'COLOR' },
  { key: 't-rmd', name: 'radius/md', resolvedType: 'FLOAT' },
  { key: 't-rlg', name: 'radius/lg', resolvedType: 'FLOAT' },
  { key: 't-hidden', name: 'color/secret', resolvedType: 'COLOR' }, // hidden from publishing
];
const imported: string[] = [];

(globalThis as any).figma = {
  currentPage: page,
  root: { children: [page] },
  getNodeByIdAsync: async (id: string) => allNodes.get(id) || null,
  getStyleByIdAsync: async (id: string) => (id === 's1' ? { name: 'Primary', paints: [solid('o-bg')] } : null),
  commitUndo: () => {},
  variables: {
    getVariableByIdAsync: async (id: string) => variables[id] || null,
    getVariableCollectionByIdAsync: async (id: string) => collections[id] || null,
    getLocalVariableCollectionsAsync: async () => Object.values(collections).filter((c) => !c.remote),
    importVariableByKeyAsync: async (key: string) => {
      if (key === 't-hidden') throw new Error('Variable is not published');
      const t = targetVars.find((v) => v.key === key)!;
      imported.push(key);
      const id = `imp-${key}`;
      variables[id] = { id, name: t.name, resolvedType: t.resolvedType, variableCollectionId: 'c-new', valuesByMode: {} };
      return variables[id];
    },
    setBoundVariableForPaint: (p: any, _f: string, v: any) => ({ ...p, boundVariables: v ? { color: A(v.id) } : {} }),
    createVariableAlias: (v: any) => A(v.id),
  },
  teamLibrary: {
    getAvailableLibraryVariableCollectionsAsync: async () => [
      { key: 'k-new', name: 'UI theme', libraryName: '[DS5] UI Library_v1.10' },
      { key: 'k-res', name: 'resolution', libraryName: '[VOL] Document Setting' },
    ],
    getVariablesInLibraryCollectionAsync: async (key: string) => (key === 'k-new' ? targetVars : []),
  },
};

const request = (over: Partial<SwapRequest> = {}): SwapRequest => ({
  sourceCollectionId: 'c-old', targetKey: 'k-new', varOverrides: {}, modeOverrides: {},
  includeInstances: false, includeOverrides: true, ...over,
});

async function freshSession() {
  const out = await scan('page', () => {});
  const resolver = new Resolver();
  const libraries = await resolver.resolve(out, () => {});
  return { session: new SwapSession({ refs: resolver.refs, nodes: out.nodes }), out, libraries };
}

const tests: Array<[string, () => Promise<void>]> = [
  ['target list excludes the source collection itself', async () => {
    const { session } = await freshSession();
    const src = await session.open('c-old');
    assert.deepEqual(src.targets.map((t) => t.key), ['local:c-local', 'k-new', 'k-res']);
    assert.equal(src.libraryName, 'Unknown library (remote)');
  }],

  ['local collection of the open file is a target; its variables bind without import', async () => {
    const { session } = await freshSession();
    const prepared = await session.prepare(request({ targetKey: 'local:c-local' }));
    const bg = prepared.preview.varRows.find((r) => r.source.name === 'color/bg/primary')!;
    assert.equal(bg.target!.id, 'l-bg');
    assert.equal(prepared.targetCollection!.id, 'c-local');
    assert.deepEqual(prepared.preview.targetModes.map((m) => m.name), ['Dark']);
    assert.equal(prepared.preview.modeLookupError, null);
  }],

  ['auto match by exact name path', async () => {
    const { session } = await freshSession();
    const { preview } = await session.prepare(request());
    const row = (name: string) => preview.varRows.find((r) => r.source.name === name)!;
    assert.equal(row('color/bg/primary').how, 'auto');
    assert.equal(row('color/bg/primary').target!.key, 't-bg');
    assert.equal(row('radius/md').target!.key, 't-rmd');
    assert.equal(row('color/text').how, 'none');
  }],

  ['type mismatch is never auto-matched', async () => {
    const { session } = await freshSession();
    const { preview, plan } = await session.prepare(request());
    const size = preview.varRows.find((r) => r.source.name === 'size/base')!;
    assert.equal(size.target, null);
    assert.equal(size.sameNameOtherType, 'STRING');
    assert.ok(plan.skipped.some((s) => s.reason === 'unmatched' && s.detail.startsWith('itemSpacing')));
    // A manual pick of the wrong type is rejected too.
    const { preview: p2 } = await session.prepare(request({ varOverrides: { 'o-size': 't-size' } }));
    assert.equal(p2.varRows.find((r) => r.source.id === 'o-size')!.how, 'none');
  }],

  ['manual mapping wins over auto match; null means skip', async () => {
    const { session } = await freshSession();
    const { preview, plan } = await session.prepare(
      request({ varOverrides: { 'o-radius': 't-rlg', 'o-text': 't-fg', 'o-bg': null } }),
    );
    const radius = preview.varRows.find((r) => r.source.id === 'o-radius')!;
    assert.equal(radius.how, 'manual');
    assert.equal(radius.target!.key, 't-rlg');
    assert.equal(preview.varRows.find((r) => r.source.id === 'o-bg')!.how, 'skip');
    assert.ok(plan.ops.some((o) => o.kind === 'binding' && o.nodeId === 'ghost' && o.target.key === 't-fg'));
    assert.ok(!plan.ops.some((o) => o.kind === 'binding' && o.sourceVariableId === 'o-bg'));
  }],

  ['nodes inside instances are excluded, the instance itself is not', async () => {
    const { session } = await freshSession();
    const { plan, preview } = await session.prepare(request());
    assert.ok(plan.skipped.some((s) => s.nodeId === 'inner' && s.reason === 'insideInstance'));
    assert.ok(plan.ops.some((o) => o.nodeId === 'btn'));
    const bg = preview.varRows.find((r) => r.source.id === 'o-bg')!;
    assert.deepEqual([bg.nodes, bg.insideInstanceNodes], [2, 1]); // card + btn swappable, inner skipped
    assert.ok(plan.skipped.some((s) => s.nodeId === 'styled' && s.reason === 'style'));
  }],

  ['explicit modes map by name; an existing target mode is kept and reported', async () => {
    const { session } = await freshSession();
    const { plan, preview } = await session.prepare(request());
    assert.deepEqual(preview.targetModes.map((m) => m.name), ['light', 'Dark']);
    assert.deepEqual(
      preview.modeRows.map((r) => `${r.source.name}→${r.target && r.target.name}:${r.how}`),
      ['Light→light:auto', 'Dark→Dark:auto'],
    );
    const card = plan.ops.find((o) => o.kind === 'mode' && o.nodeId === 'card')!;
    assert.ok(card.kind === 'mode' && card.keepExisting === null);
    const pageOp = plan.ops.find((o) => o.kind === 'mode' && o.nodeId === '0:1')!;
    assert.ok(pageOp.kind === 'mode' && pageOp.keepExisting!.name === 'Dark' && pageOp.source.name === 'Light');
    assert.equal(plan.summary.keptModes, 1);
    // Manual override of a mode
    const { preview: p2 } = await session.prepare(request({ modeOverrides: { 'm-dark': 'n-light' } }));
    assert.equal(p2.modeRows.find((r) => r.source.modeId === 'm-dark')!.target!.name, 'light');
  }],

  ['planner skips mode ops when target modes are unknown', async () => {
    const { out } = await freshSession();
    const plan = planSwap({
      bindings: [{ nodeId: 'card', loc: { t: 'explicitMode' }, detail: 'explicit mode', modeId: 'm-dark' }],
      nodes: out.nodes,
      varMatches: [],
      modeMatches: [],
      targetCollectionId: null,
      targetModes: [],
      includeInstances: false,
      includeOverrides: true,
      instanceFacts: {},
    });
    assert.equal(plan.ops.length, 0);
    assert.equal(plan.skipped[0].note, '대상 컬렉션 모드를 불러오지 못함');
  }],

  ['summary counts', async () => {
    const { session } = await freshSession();
    const { preview } = await session.prepare(request());
    // ops: card fills, card cornerRadius, btn fills, card mode, page mode (kept)
    assert.deepEqual(preview.summary, {
      bindings: 5, nodes: 3, unmatched: 2 /* itemSpacing, ghost */, insideInstance: 1, keptModes: 1, otherSkipped: 1,
      originalComponents: 0, originalBindings: 0, overrideBindings: 0, overrideNodes: 0,
    });
  }],

  ['apply: continues past failures, reports import errors and kept modes, re-scan shows what is left', async () => {
    const { session } = await freshSession();
    const prepared = await session.prepare(request({ varOverrides: { 'o-text': 't-hidden' } }));
    const report = await new SwapApplier(prepared).run(() => {});

    assert.equal(report.failed.length, 1);
    assert.equal(report.failed[0].nodeId, 'ghost');
    assert.match(report.failed[0].reason!, /hidden from publishing/);
    assert.equal(report.importFailures.length, 1);
    assert.deepEqual(report.keptModes.map((k) => `${k.nodeName}: ${k.from} → ${k.to}`), ['Page 1: Light → Dark']);
    assert.equal(report.succeeded.length, 4);

    const card = allNodes.get('card');
    assert.equal(card.fills[0].boundVariables.color.id, 'imp-t-bg');
    assert.equal(card.boundVariables.cornerRadius.id, 'imp-t-rmd');
    assert.deepEqual(card.explicitVariableModes, { 'c-new': 'n-dark' });
    assert.deepEqual(page.explicitVariableModes, { 'c-new': 'n-dark' });

    const { libraries } = await freshSession();
    const old = libraries.flatMap((l) => l.collections).find((c) => c.collectionId === 'c-old')!;
    assert.deepEqual(old.nodes.map((n) => n.id).sort(), ['card', 'ghost', 'inner', 'styled']);
  }],

  // Runs after the apply test, on what it left bound to c-old.
  ['unbind: detaches variables keeping the value, clears source modes, honours skip', async () => {
    const ghost = allNodes.get('ghost');
    ghost.explicitVariableModes = { 'c-old': 'm-light', 'c-new': 'n-light' };
    ghost.boundVariables = { cornerRadius: A('o-radius') };
    const { session } = await freshSession();
    const prepared = await session.prepare(request({ targetKey: UNBIND_KEY, varOverrides: { 'o-radius': null } }));
    assert.equal(prepared.preview.modeLookupError, null);
    assert.ok(!prepared.plan.skipped.some((s) => s.reason === 'unmatched' && s.detail === 'explicit mode'));

    const report = await new SwapApplier(prepared).run(() => {});
    assert.equal(report.failed.length, 0);
    assert.deepEqual(ghost.fills[0].boundVariables, {});
    assert.deepEqual(ghost.fills[0].color, { r: 0, g: 0, b: 0 }); // value kept
    assert.equal(ghost.boundVariables.cornerRadius.id, 'o-radius'); // skipped
    assert.deepEqual(ghost.explicitVariableModes, { 'c-new': 'n-light' }); // only the source mode cleared
  }],

  ['gradient stop: swapped and unbound in place, other stops untouched', async () => {
    const ghost = allNodes.get('ghost');
    const stop = (pos: number, varId?: string) => ({
      position: pos, color: { r: pos, g: 0, b: 0, a: 1 }, ...(varId ? { boundVariables: { color: A(varId) } } : {}),
    });
    ghost.strokes = [{ type: 'GRADIENT_LINEAR', gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops: [stop(0), stop(1, 'o-bg')] }];

    let s = (await freshSession()).session;
    const swapped = await s.prepare(request({ varOverrides: { 'o-radius': null } }));
    assert.ok(swapped.plan.ops.some((o) => o.kind === 'binding' && o.loc.t === 'gradientStop'));
    let report = await new SwapApplier(swapped).run(() => {});
    assert.equal(report.failed.length, 0);
    assert.equal(ghost.strokes[0].gradientStops[1].boundVariables.color.id, 'imp-t-bg');
    assert.equal(ghost.strokes[0].gradientStops[1].position, 1);
    assert.deepEqual(ghost.strokes[0].gradientStops[0], stop(0));

    s = (await freshSession()).session;
    report = await new SwapApplier(await s.prepare(request({ sourceCollectionId: 'c-new', targetKey: UNBIND_KEY }))).run(() => {});
    assert.ok(!report.failed.some((f) => f.nodeId === 'ghost'));
    assert.deepEqual(ghost.strokes[0].gradientStops[1], { position: 1, color: { r: 1, g: 0, b: 0, a: 1 } }); // color kept
  }],

  ['gradient stop: a binding Figma silently drops is reported as failed', async () => {
    const ghost = allNodes.get('ghost');
    ghost.strokes = [{ type: 'GRADIENT_LINEAR', gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops: [
      { position: 0, color: { r: 0, g: 0, b: 0, a: 1 }, boundVariables: { color: A('o-bg') } },
    ] }];
    const original = ghost.setStrokesAsync;
    ghost.setStrokesAsync = async (p: any[]) => { // strips stop bindings like an unsupported write would
      ghost.strokes = p.map((x) => ({ ...x, gradientStops: x.gradientStops.map(({ boundVariables, ...r }: any) => r) }));
    };
    try {
      const { session } = await freshSession();
      const report = await new SwapApplier(await session.prepare(request({ varOverrides: { 'o-radius': null } }))).run(() => {});
      const f = report.failed.find((x) => x.nodeId === 'ghost' && x.detail.startsWith('strokes[0].gradientStops[0]'));
      assert.ok(f);
      assert.match(f!.reason!, /반영하지 않았습니다/);
    } finally {
      ghost.setStrokesAsync = original;
    }
  }],
];

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`✓ ${name}`);
    } catch (e) {
      failed++;
      console.log(`✗ ${name}\n  ${((e as Error).stack || String(e)).split('\n').slice(0, 6).join('\n  ')}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
