// Runs scanner + resolver end-to-end against a minimal fake `figma` global.
// Run with: npm test
import assert from 'node:assert/strict';
import { RANK_GROUP_LABELS } from '../src/ranking';
import { rescanCollection } from '../src/rescan';
import { Resolver } from '../src/resolver';
import { scan } from '../src/scanner';
import type { LibraryGroup } from '../src/types';

const A = (id: string) => ({ type: 'VARIABLE_ALIAS', id });

function withParents(node: any, parent: any = null) {
  node.parent = parent;
  (node.children || []).forEach((c: any) => withParents(c, node));
  return node;
}

const label = {
  id: 'label', name: 'Label', type: 'TEXT', visible: true, fills: [], boundVariables: {},
  getStyledTextSegments: () => [{
    start: 0, end: 4,
    boundVariables: { fontSize: A('v-res') },
    fills: [{ type: 'SOLID', boundVariables: { color: A('v-ui') } }],
    fillStyleId: '', textStyleId: '',
  }],
};

// Layer order is deliberately different from the expected sort order.
const page = withParents({
  id: '0:1', name: 'Page 1', type: 'PAGE',
  explicitVariableModes: { 'c-old': 'm2', 'c-ui': 'm' },
  children: [
    { id: 'inst-host', name: 'Visible inst host', type: 'INSTANCE', visible: true, children: [
      { id: 'visible-inner', name: 'Visible inner', type: 'RECTANGLE', visible: true, fills: [{ type: 'SOLID', boundVariables: { color: A('v-ui') } }] },
    ] },
    { id: 'indirect-visible', name: 'Indirect visible', type: 'RECTANGLE', visible: true, boundVariables: { cornerRadius: A('v-res-alias') } },
    { id: 'visible-direct', name: 'Visible direct', type: 'RECTANGLE', visible: true, fills: [{ type: 'SOLID', boundVariables: { color: A('v-ui') } }] },
    {
      id: 'hidden-frame', name: 'Hidden frame', type: 'FRAME', visible: false,
      fills: [{ type: 'SOLID', boundVariables: { color: A('v-ui') } }],
      boundVariables: { fills: [A('v-ui')], itemSpacing: A('v-res'), width: A('v-res'), height: A('v-res') },
      fillStyleId: 's1',
      children: [{
        id: 'btn', name: 'Btn', type: 'INSTANCE', visible: true,
        effects: [{ type: 'DROP_SHADOW', boundVariables: { radius: A('v-alias') } }],
        children: [label],
      }],
    },
    { id: 'mode-frame', name: 'Mode frame', type: 'FRAME', visible: true, explicitVariableModes: { 'c-ui': 'm' }, children: [] },
  ],
});

const variables: Record<string, any> = {
  'v-ui': { name: 'bg/primary', variableCollectionId: 'c-ui', valuesByMode: { m: { r: 1, g: 0, b: 0 } } },
  'v-res': { name: 'size/base', variableCollectionId: 'c-res', valuesByMode: { m: 4 } },
  'v-alias': { name: 'shadow/r', variableCollectionId: 'c-ui', valuesByMode: { m: A('v-res') } },
  'v-res-alias': { name: 'radius/ui', variableCollectionId: 'c-res', valuesByMode: { m: A('v-ui') } },
  'v-style': { name: 'brand/500', variableCollectionId: 'c-old', valuesByMode: { m: 1 } },
};
const collections: Record<string, any> = {
  'c-ui': { name: 'UI theme', remote: true, key: 'k-ui', modes: [{ modeId: 'm', name: 'Light' }] },
  'c-res': { name: 'resolution', remote: false, key: 'k-res', modes: [{ modeId: 'm', name: 'Default' }] },
  'c-old': { name: 'VSM theme', remote: true, key: 'k-old', modes: [{ modeId: 'm2', name: 'Dark' }] },
};

function findNode(node: any, id: string): any {
  if (node.id === id) return node;
  for (const c of node.children || []) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return null;
}

(globalThis as any).figma = {
  currentPage: page,
  root: { children: [page] },
  getNodeByIdAsync: async (id: string) => findNode(page, id),
  variables: {
    getVariableByIdAsync: async (id: string) => variables[id] || null,
    getVariableCollectionByIdAsync: async (id: string) => collections[id] || null,
  },
  getStyleByIdAsync: async (id: string) =>
    id === 's1' ? { name: 'Primary', paints: [{ type: 'SOLID', boundVariables: { color: A('v-style') } }] } : null,
  teamLibrary: {
    getAvailableLibraryVariableCollectionsAsync: async () => [
      { key: 'k-ui', name: 'UI theme', libraryName: '[DS5] UI Library_v1.10' },
    ],
  },
};

function collection(libs: LibraryGroup[], name: string) {
  for (const lib of libs) for (const c of lib.collections) if (c.collectionName === name) return { lib, c };
  throw new Error(`collection ${name} not found`);
}

const tests: Array<[string, (libs: LibraryGroup[]) => void]> = [
  ['library classification', (libs) => {
    assert.deepEqual(
      libs.map((l) => `${l.libraryName}:${l.source}`),
      ['[DS5] UI Library_v1.10:library', 'Unknown library (remote):unknown-remote', 'Local (this file):local'],
    );
  }],

  ['hidden / instance flags are inherited', (libs) => {
    const { c } = collection(libs, 'UI theme');
    const byId = new Map(c.nodes.map((n) => [n.id, n]));
    assert.equal(byId.get('btn')!.hidden, true);
    assert.equal(byId.get('btn')!.insideInstance, false);
    assert.equal(byId.get('label')!.insideInstance, true);
    assert.deepEqual(byId.get('label')!.path, ['Hidden frame', 'Btn']);
  }],

  ['paint bindings are not double-counted', (libs) => {
    const hidden = collection(libs, 'UI theme').c.nodes.find((n) => n.id === 'hidden-frame')!;
    assert.deepEqual(hidden.details, ['fills[0].color → bg/primary']);
  }],

  ['explicit mode, style and indirect alias refs', (libs) => {
    const old = collection(libs, 'VSM theme').c.nodes;
    assert.ok(old.some((n) => n.type === 'PAGE' && n.details.includes('explicit mode: Dark')));
    assert.ok(old.some((n) => n.details.includes('fill style "Primary" → paints[0].color → brand/500')));
    const btnRes = collection(libs, 'resolution').c.nodes.find((n) => n.id === 'btn')!;
    assert.deepEqual(btnRes.kinds, ['indirect alias']);
    // The intermediate variable's library / collection is named, since same-named collections can differ.
    assert.ok(btnRes.details.includes('effects[0].radius → shadow/r [[DS5] UI Library_v1.10 / UI theme] ⇢ size/base'));
  }],

  ['sort order: rank groups, indirect-only last, then layer order', (libs) => {
    const { c } = collection(libs, 'UI theme');
    assert.deepEqual(
      c.nodes.map((n) => `${n.name}#${n.group}`),
      [
        'Page 1#0', // page explicit mode
        'Mode frame#1', // node explicit mode
        'Hidden frame#2', // hidden, fixable in place (layer order kept)
        'Btn#2',
        'Label#3', // hidden, inside instance
        'Visible direct#4',
        'Visible inner#5', // visible, inside instance
        'Indirect visible#6', // only via radius/ui's alias: listed last, not counted
      ],
    );
    assert.equal(RANK_GROUP_LABELS[c.nodes[4].group], '숨김(인스턴스 내부)');
  }],
];

(async () => {
  const out = await scan('page', () => {});
  const resolver = new Resolver();
  const libs = await resolver.resolve(out, () => {});
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      fn(libs);
      console.log(`✓ ${name}`);
    } catch (e) {
      failed++;
      console.log(`✗ ${name}\n  ${(e as Error).message.split('\n').join('\n  ')}`);
    }
  }

  // Runs last: it mutates the fixture.
  const rescanName = 'collection re-scan: only listed nodes are re-read, others untouched';
  try {
    const count = (l: LibraryGroup[], name: string) =>
      l.flatMap((x) => x.collections).find((c) => c.collectionName === name)?.nodes.length ?? 0;
    const resolutionBefore = count(libs, 'resolution');

    findNode(page, 'visible-direct').fills = []; // binding removed by hand in Figma
    const host = findNode(page, 'inst-host');
    host.children = []; // 'Visible inner' deleted

    const r = await rescanCollection(out, resolver.refs, 'c-ui');
    const ui = r.libraries.flatMap((x) => x.collections).find((c) => c.collectionId === 'c-ui')!;
    assert.deepEqual([r.before, r.after], [7, 5]); // 'Indirect visible' is listed but not counted
    assert.ok(!ui.nodes.some((n) => n.id === 'visible-direct' || n.id === 'visible-inner'));
    assert.equal(count(r.libraries, 'resolution'), resolutionBefore); // shared nodes re-read, same result
    assert.ok(!r.out.nodes.has('visible-inner'));
    console.log(`✓ ${rescanName}`);
  } catch (e) {
    failed++;
    console.log(`✗ ${rescanName}\n  ${(e as Error).message.split('\n').join('\n  ')}`);
  }
  console.log(`\n${tests.length + 1 - failed}/${tests.length + 1} passed`);
  process.exit(failed ? 1 : 0);
})();
