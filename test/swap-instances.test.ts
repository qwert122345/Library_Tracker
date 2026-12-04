// Variable swap inside instances: original (local main component) first, instance override otherwise.
// Run with: npm test
import assert from 'node:assert/strict';
import { Resolver } from '../src/resolver';
import { scan } from '../src/scanner';
import { SwapApplier } from '../src/swap/applier';
import { instanceLevels } from '../src/swap/instances';
import { SwapSession } from '../src/swap/session';
import type { ScanScope } from '../src/types';
import type { SwapRequest } from '../src/swap/types';

const A = (id: string) => ({ type: 'VARIABLE_ALIAS', id });
const solid = (varId: string) => ({ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, boundVariables: { color: A(varId) } });

const allNodes = new Map<string, any>();
const loadedPages: string[] = [];

/**
 * Fake node. With `inherit`, fills / explicitVariableModes fall through to that (main-side) node
 * until the node gets its own value — i.e. an instance override.
 */
function mk(props: any, inherit?: string): any {
  const { fills, explicitVariableModes, children = [], ...rest } = props;
  const n: any = {
    visible: true, boundVariables: {}, children,
    _fills: fills, _modes: explicitVariableModes,
    get fills() { return this._fills !== undefined ? this._fills : inherit ? allNodes.get(inherit).fills : []; },
    get explicitVariableModes() {
      return this._modes !== undefined ? this._modes : inherit ? allNodes.get(inherit).explicitVariableModes : {};
    },
    async setFillsAsync(p: any[]) { this._fills = p; },
    setExplicitVariableModeForCollection(c: any, modeId: string) { this._modes = { ...this.explicitVariableModes, [c.id]: modeId }; },
    clearExplicitVariableModeForCollection(c: any) { const m = { ...this.explicitVariableModes }; delete m[c.id]; this._modes = m; },
    ...rest,
  };
  allNodes.set(n.id, n);
  children.forEach((c: any) => (c.parent = n));
  return n;
}

const instance = (id: string, main: () => any, children: any[]) =>
  mk({ id, name: id, type: 'INSTANCE', children, getMainComponentAsync: async () => main() });

// ---- Remote library components (not in the document tree) ----
const btnMain = mk({ id: 'btn-main', name: 'Button', type: 'COMPONENT', remote: true, children: [
  mk({ id: 'btn-label', name: 'Label', type: 'RECTANGLE', fills: [solid('o-bg')] }),
] });
btnMain.parent = null;
const chipMain = mk({ id: 'chip-main', name: 'Chip', type: 'COMPONENT', remote: true, children: [
  mk({ id: 'chip-dot', name: 'Dot', type: 'RECTANGLE', fills: [solid('o-bg')] }),
] });
chipMain.parent = null;

// ---- Local main component "Card" on another page ----
const cardMain = mk({ id: 'card-main', name: 'Card', type: 'COMPONENT', remote: false, children: [
  mk({ id: 'card-bg', name: 'Bg', type: 'RECTANGLE', fills: [solid('o-bg')] }),
  mk({ id: 'card-pad', name: 'Pad', type: 'RECTANGLE', fills: [] }),
  mk({ id: 'card-mode', name: 'Themed', type: 'FRAME', explicitVariableModes: { 'c-old': 'm-dark' } }),
  instance('nb', () => btnMain, [mk({ id: 'Inb;btn-label', name: 'Label', type: 'RECTANGLE' }, 'btn-label')]),
] });
const compPage = mk({ id: 'comp-page', name: 'Components', type: 'PAGE', children: [cardMain],
  loadAsync: async () => { loadedPages.push('comp-page'); } });

// ---- Page with instances ----
const cardInstance = (id: string, bgOverride?: any[]) =>
  instance(id, () => cardMain, [
    mk({ id: `I${id};card-bg`, name: 'Bg', type: 'RECTANGLE', ...(bgOverride ? { fills: bgOverride } : {}) }, 'card-bg'),
    instance(`I${id};nb`, () => btnMain, [mk({ id: `I${id};nb;btn-label`, name: 'Label', type: 'RECTANGLE' }, 'Inb;btn-label')]),
  ]);
const i1 = cardInstance('i1');
i1.children.push(
  mk({ id: 'Ii1;card-pad', name: 'Pad', type: 'RECTANGLE', fills: [solid('o-bg')], parent: i1 }, 'card-pad'), // own override, main has none
  mk({ id: 'Ii1;card-mode', name: 'Themed', type: 'FRAME', parent: i1 }, 'card-mode'),
);
const i2 = cardInstance('i2', [solid('o-bg')]); // bg carries its own override of the same source variable
const chip1 = instance('chip1', () => chipMain, [
  mk({
    id: 'Ichip1;chip-dot', name: 'Dot', type: 'RECTANGLE',
    async setFillsAsync() { throw new Error('This property cannot be overridden'); },
  }, 'chip-dot'),
]);
const ghost = instance('ghost', () => cardMain, [
  mk({ id: 'Ighost;missing', name: 'Orphan', type: 'RECTANGLE', fills: [solid('o-bg')] }), // no 'missing' in Card
]);
const page = mk({ id: 'p1', name: 'Page 1', type: 'PAGE', children: [i1, i2, chip1, ghost], loadAsync: async () => {} });
compPage.parent = null;
page.parent = null;

const variables: Record<string, any> = {
  'o-bg': { name: 'color/bg', resolvedType: 'COLOR', variableCollectionId: 'c-old', valuesByMode: {} },
};
const collections: Record<string, any> = {
  'c-old': { id: 'c-old', name: 'UI theme', remote: true, key: 'k-old', modes: [{ modeId: 'm-dark', name: 'Dark' }] },
  'c-new': { id: 'c-new', name: 'UI theme', remote: true, key: 'k-new', modes: [{ modeId: 'n-dark', name: 'Dark' }] },
};

(globalThis as any).figma = {
  currentPage: page,
  root: { children: [page, compPage] },
  getNodeByIdAsync: async (id: string) => allNodes.get(id) || null,
  getStyleByIdAsync: async () => null,
  commitUndo: () => {},
  variables: {
    getVariableByIdAsync: async (id: string) => variables[id] || null,
    getVariableCollectionByIdAsync: async (id: string) => collections[id] || null,
    getLocalVariableCollectionsAsync: async () => [],
    importVariableByKeyAsync: async (key: string) => {
      const id = `imp-${key}`;
      variables[id] = { id, name: 'color/bg', resolvedType: 'COLOR', variableCollectionId: 'c-new', valuesByMode: {} };
      return variables[id];
    },
    setBoundVariableForPaint: (p: any, _f: string, v: any) => ({ ...p, boundVariables: { color: A(v.id) } }),
  },
  teamLibrary: {
    getAvailableLibraryVariableCollectionsAsync: async () => [{ key: 'k-new', name: 'UI theme', libraryName: 'DS v1.10' }],
    getVariablesInLibraryCollectionAsync: async () => [{ key: 't-bg', name: 'color/bg', resolvedType: 'COLOR' }],
  },
};

const request = (over: Partial<SwapRequest> = {}): SwapRequest => ({
  sourceCollectionId: 'c-old', targetKey: 'k-new', varOverrides: {}, modeOverrides: {},
  includeInstances: true, includeOverrides: true, ...over,
});

async function prepare(over: Partial<SwapRequest> = {}, scope: ScanScope = 'page') {
  const out = await scan(scope, () => {});
  const resolver = new Resolver();
  await resolver.resolve(out, () => {});
  return new SwapSession({ refs: resolver.refs, nodes: out.nodes }).prepare(request(over));
}

const opOn = (ops: any[], nodeId: string) => ops.filter((o) => o.nodeId === nodeId);

const tests: Array<[string, () => Promise<void>]> = [
  ['instance ID parsing, nested levels innermost first', async () => {
    assert.deepEqual(instanceLevels('Ii1;card-bg'), [{ instanceId: 'i1', correspondingId: 'card-bg' }]);
    assert.deepEqual(instanceLevels('I1:2;3:4;5:6'), [
      { instanceId: 'I1:2;3:4', correspondingId: '5:6' },
      { instanceId: '1:2', correspondingId: 'I3:4;5:6' },
    ]);
    assert.deepEqual(instanceLevels('12:34'), []);
    assert.deepEqual(instanceLevels('I1:2;'), []);
  }],

  ['checkbox off → instance children skipped as before', async () => {
    const { plan } = await prepare({ includeInstances: false });
    assert.equal(plan.ops.length, 0);
    assert.equal(plan.skipped.filter((s) => s.reason === 'insideInstance' && s.note === '인스턴스 내부라 건너뜀').length, 8);
  }],

  ['local main → original fix (page of the main is loaded)', async () => {
    loadedPages.length = 0;
    const { plan } = await prepare();
    const [bg] = opOn(plan.ops, 'card-bg');
    assert.equal(bg.via, 'original');
    assert.deepEqual(bg.component, { id: 'card-main', name: 'Card' });
    assert.ok(loadedPages.includes('comp-page'));
    const [mode] = opOn(plan.ops, 'card-mode');
    assert.equal(mode.kind, 'mode');
    assert.equal(mode.via, 'original');
  }],

  ['several instances of one main → the original is fixed once', async () => {
    const { plan, preview } = await prepare();
    const bgOps = opOn(plan.ops, 'card-bg');
    assert.equal(bgOps.length, 1);
    assert.deepEqual(bgOps[0].instanceIds, ['i1', 'i2']);
    assert.deepEqual(bgOps[0].followUps.map((f: any) => f.nodeId), ['Ii1;card-bg', 'Ii2;card-bg']);
    assert.deepEqual(preview.originalGroups, [{ componentId: 'card-main', componentName: 'Card', bindings: 3, instances: 2 }]);
  }],

  ['nested instance: remote inner main is passed, local outer main is fixed', async () => {
    const { plan } = await prepare();
    const labelOps = opOn(plan.ops, 'Inb;btn-label');
    assert.equal(labelOps.length, 1);
    assert.equal(labelOps[0].via, 'original');
    assert.deepEqual(labelOps[0].followUps.map((f: any) => f.nodeId), ['Ii1;nb;btn-label', 'Ii2;nb;btn-label']);
  }],

  ['remote main → override; unknown corresponding node → override; no source in main → override', async () => {
    const { plan, preview } = await prepare();
    const why = Object.fromEntries(preview.overrides.map((o) => [o.nodeId, o.why]));
    assert.deepEqual(why, {
      'Ii1;card-pad': '로컬 메인에는 소스 바인딩이 없음 (인스턴스 오버라이드)',
      'Ichip1;chip-dot': '원격 라이브러리 컴포넌트 (Chip)',
      'Ighost;missing': '로컬 메인에서 대응 노드를 확실히 찾지 못함',
    });
    assert.ok(preview.overrides.every((o) => opOn(plan.ops, o.nodeId)[0].via === 'override'));
    assert.equal(plan.summary.overrideBindings, 3);
    assert.equal(plan.summary.originalComponents, 1);
  }],

  ['override group excluded → those bindings are skipped with the reason', async () => {
    const { plan } = await prepare({ includeOverrides: false });
    assert.equal(plan.summary.overrideBindings, 0);
    const notes = plan.skipped.filter((s) => s.note.startsWith('오버라이드 그룹 제외됨')).map((s) => s.nodeId).sort();
    assert.deepEqual(notes, ['Ichip1;chip-dot', 'Ighost;missing', 'Ii1;card-pad']);
    assert.equal(opOn(plan.ops, 'card-bg').length, 1); // originals still applied
  }],

  ['main component page also scanned → still one op per main node', async () => {
    const { plan } = await prepare({}, 'all');
    assert.equal(opOn(plan.ops, 'card-bg').length, 1);
    assert.equal(opOn(plan.ops, 'card-bg')[0].via, 'original');
    const label = opOn(plan.ops, 'Inb;btn-label');
    assert.equal(label.length, 1); // its own remote-override binding merged into the original edit
    assert.equal(label[0].via, 'original');
  }],

  ['apply: original first, re-check instances, override only leftovers, failures reported', async () => {
    const prepared = await prepare();
    const report = await new SwapApplier(prepared).run(() => {});
    const by = (via: string) => report.succeeded.filter((r) => r.via === via).map((r) => r.nodeId).sort();

    assert.deepEqual(by('original'), ['Inb;btn-label', 'card-bg', 'card-mode']);
    assert.deepEqual(by('override'), ['Ighost;missing', 'Ii1;card-pad', 'Ii2;card-bg']);
    assert.equal(report.resolvedViaOriginal, 4); // i1 bg, both labels, i1 mode
    assert.equal(report.failed.length, 1);
    assert.equal(report.failed[0].nodeId, 'Ichip1;chip-dot');
    assert.equal(report.failed[0].via, 'override');
    assert.match(report.failed[0].reason!, /^오버라이드 실패: This property cannot be overridden/);

    assert.equal(allNodes.get('Ii1;card-bg').fills[0].boundVariables.color.id, 'imp-t-bg'); // inherited from main
    assert.equal(allNodes.get('Ii2;card-bg').fills[0].boundVariables.color.id, 'imp-t-bg'); // own override rewritten
    assert.deepEqual(allNodes.get('Ii1;card-mode').explicitVariableModes, { 'c-new': 'n-dark' });
    assert.deepEqual(report.succeeded.find((r) => r.nodeId === 'card-bg')!.instanceIds, ['i1', 'i2']);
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
      console.log(`✗ ${name}\n  ${((e as Error).stack || String(e)).split('\n').slice(0, 8).join('\n  ')}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
