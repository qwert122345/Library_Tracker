import type { BindingLoc, NodeInfo, RawRef, RefKind, ScanScope } from './types';

const YIELD_EVERY = 200;

/** Linked list of ancestor names so each stack frame doesn't copy a path array. */
interface PathLink {
  name: string;
  parent: PathLink | null;
}

interface Ctx {
  page: PageNode;
  hidden: boolean;
  insideInstance: boolean;
  chain: PathLink | null;
}

export interface ScanOutput {
  refs: RawRef[];
  nodes: Map<string, NodeInfo>;
  visited: number;
  warnings: string[];
  /** For 'selection' scope: the roots that were scanned, so a re-scan can repeat it. */
  rootIds?: string[];
}

export type ProgressFn = (visited: number, label: string) => void;

const STYLE_SLOTS = [
  ['fillStyleId', 'fill'],
  ['strokeStyleId', 'stroke'],
  ['effectStyleId', 'effect'],
  ['textStyleId', 'text'],
  ['gridStyleId', 'grid'],
] as const;

// These boundVariables entries mirror the per-item bindings read in steps 1 and 3 with less detail.
const COVERED_ELSEWHERE = new Set(['fills', 'strokes', 'effects', 'layoutGrids', 'textRangeFills']);

// On TEXT nodes these are reported per range by getStyledTextSegments instead.
const TEXT_FIELDS = new Set([
  'fontFamily', 'fontSize', 'fontStyle', 'fontWeight',
  'letterSpacing', 'lineHeight', 'paragraphSpacing', 'paragraphIndent',
]);

const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Walks any plain API value (Paint, Effect, boundVariables map, VariableComposedColor...)
 * and reports every VariableAlias with its path. Generic so new bindable fields are picked up
 * without code changes.
 */
export function collectAliases(
  value: unknown,
  path: string,
  out: (id: string, path: string) => void,
  depth = 0,
): void {
  if (value === null || typeof value !== 'object' || depth > 8) return;
  if (Array.isArray(value)) {
    value.forEach((v, i) => collectAliases(v, `${path}[${i}]`, out, depth + 1));
    return;
  }
  const obj = value as Record<string, unknown>;
  if (obj.type === 'VARIABLE_ALIAS' && typeof obj.id === 'string') {
    out(obj.id, path);
    return;
  }
  for (const key of Object.keys(obj)) {
    collectAliases(obj[key], path ? `${path}.${key}` : key, out, depth + 1);
  }
}

function kindForField(field: string): RefKind {
  switch (field) {
    case 'fills':
    case 'strokes':
    case 'effects':
    case 'layoutGrids':
      return field;
    case 'componentProperties':
      return 'componentProperty';
    default:
      return 'property';
  }
}

/**
 * Turns a normalized alias path (".boundVariables" stripped) into a writable location.
 * Every segment comes from API keys, so the shapes below are exhaustive for current typings.
 */
export function locFromPath(p: string): BindingLoc {
  let m: RegExpMatchArray | null;
  if ((m = p.match(/^(fills|strokes)\[(\d+)\]\.color$/))) {
    return { t: 'paint', field: m[1] as 'fills' | 'strokes', index: +m[2] };
  }
  if ((m = p.match(/^(fills|strokes)\[(\d+)\]\.gradientStops\[(\d+)\]\.color$/))) {
    return { t: 'gradientStop', field: m[1] as 'fills' | 'strokes', index: +m[2], stop: +m[3] };
  }
  if ((m = p.match(/^effects\[(\d+)\]\.(\w+)$/))) {
    return { t: 'effect', index: +m[1], field: m[2] as VariableBindableEffectField };
  }
  if ((m = p.match(/^layoutGrids\[(\d+)\]\.(\w+)$/))) {
    return { t: 'grid', index: +m[1], field: m[2] as VariableBindableLayoutGridField };
  }
  if ((m = p.match(/^text\[(\d+)-(\d+)\]\.fills\[(\d+)\]\.color$/))) {
    return { t: 'textRangeFill', start: +m[1], end: +m[2], index: +m[3] };
  }
  if ((m = p.match(/^text\[(\d+)-(\d+)\]\.(\w+)$/))) {
    return { t: 'textRange', start: +m[1], end: +m[2], field: m[3] as VariableBindableTextField };
  }
  if (/^\w+$/.test(p)) return { t: 'field', field: p as VariableBindableNodeField };
  return { t: 'unsupported', why: `알 수 없는 바인딩 위치 (${p})` };
}

function chainToPath(chain: PathLink | null): string[] {
  const out: string[] = [];
  for (let l = chain; l; l = l.parent) out.push(l.name);
  return out.reverse();
}

class Collector {
  refs: RawRef[] = [];
  nodes = new Map<string, NodeInfo>();
  warnings: string[] = [];
  visited = 0;

  private seen = new Set<string>();

  constructor(private onProgress: ProgressFn) {}

  private add(node: BaseNode, ctx: Ctx, ref: RawRef) {
    const key = `${ref.nodeId}|${ref.variableId || ref.collectionId || ref.styleId}|${ref.detail}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.refs.push(ref);
    if (!this.nodes.has(node.id)) {
      this.nodes.set(node.id, {
        id: node.id,
        name: node.name,
        type: node.type,
        pageId: ctx.page.id,
        pageName: ctx.page.name,
        path: chainToPath(ctx.chain),
        hidden: ctx.hidden,
        insideInstance: ctx.insideInstance,
      });
      const modes = (node as any).explicitVariableModes;
      if (modes && Object.keys(modes).length) this.nodes.get(node.id)!.explicitModes = { ...modes };
    }
  }

  private addAliases(node: BaseNode, ctx: Ctx, value: unknown, path: string, kind?: RefKind) {
    collectAliases(value, path, (variableId, rawPath) => {
      const p = rawPath.replace(/\.boundVariables/g, '');
      this.add(node, ctx, {
        nodeId: node.id,
        kind: kind || kindForField(p.split(/[.[]/)[0]),
        detail: p,
        loc: locFromPath(p),
        variableId,
      });
    });
  }

  inspect(node: BaseNode, ctx: Ctx) {
    const n = node as any;

    // 1. Paint / effect / grid arrays: per-item boundVariables (incl. gradient stops).
    for (const field of ['fills', 'strokes', 'effects', 'layoutGrids'] as const) {
      const arr = n[field];
      if (Array.isArray(arr)) this.addAliases(node, ctx, arr, field, field);
    }

    // 2. node.boundVariables: every other bindable field (array-valued text fields included).
    if (n.boundVariables) {
      for (const field of Object.keys(n.boundVariables)) {
        if (COVERED_ELSEWHERE.has(field)) continue;
        if (node.type === 'TEXT' && TEXT_FIELDS.has(field)) continue;
        if (field === 'componentProperties') {
          // Property names are user-defined (may contain '.', '#'), so don't encode them in a parsed path.
          const props = n.boundVariables.componentProperties;
          for (const name of Object.keys(props)) {
            const alias = props[name];
            if (!alias || alias.type !== 'VARIABLE_ALIAS') continue;
            this.add(node, ctx, {
              nodeId: node.id,
              kind: 'componentProperty',
              detail: `componentProperties.${name}`,
              loc: { t: 'componentProperty', name },
              variableId: alias.id,
            });
          }
          continue;
        }
        this.addAliases(node, ctx, n.boundVariables[field], field);
      }
    }

    // 3. Text: partial-range bindings and per-range styles.
    if (node.type === 'TEXT') {
      const segments = (node as TextNode).getStyledTextSegments([
        'boundVariables',
        'fills',
        'fillStyleId',
        'textStyleId',
      ]);
      for (const seg of segments) {
        const range = `text[${seg.start}-${seg.end}]`;
        this.addAliases(node, ctx, seg.boundVariables, range, 'text segment');
        this.addAliases(node, ctx, seg.fills, `${range}.fills`, 'text segment');
        if (seg.fillStyleId) this.addStyle(node, ctx, seg.fillStyleId, `${range} fill`);
        if (seg.textStyleId) this.addStyle(node, ctx, seg.textStyleId, `${range} text`);
      }
    }

    // 4. Styles applied to the node (expanded to their bound variables by the resolver).
    for (const [prop, label] of STYLE_SLOTS) {
      const id = n[prop];
      if (typeof id === 'string' && id) this.addStyle(node, ctx, id, label);
    }

    // 5. Explicit variable modes (pages included).
    const modes: Record<string, string> | undefined = n.explicitVariableModes;
    if (modes) {
      for (const collectionId of Object.keys(modes)) {
        this.add(node, ctx, {
          nodeId: node.id,
          kind: 'explicit mode',
          detail: 'explicit mode',
          loc: { t: 'explicitMode' },
          collectionId,
          modeId: modes[collectionId],
        });
      }
    }
  }

  private addStyle(node: BaseNode, ctx: Ctx, styleId: string, slot: string) {
    this.add(node, ctx, { nodeId: node.id, kind: 'style', detail: slot, loc: { t: 'style' }, styleId });
  }

  async walk(root: BaseNode, rootCtx: Ctx) {
    const stack: Array<{ node: BaseNode; ctx: Ctx }> = [{ node: root, ctx: rootCtx }];
    while (stack.length) {
      const { node, ctx: parentCtx } = stack.pop()!;
      const isPage = node.type === 'PAGE';
      const ctx: Ctx = isPage
        ? { ...parentCtx, page: node as PageNode }
        : {
            page: parentCtx.page,
            hidden: parentCtx.hidden || (node as SceneNode).visible === false,
            insideInstance: parentCtx.insideInstance,
            chain: parentCtx.chain,
          };

      try {
        this.inspect(node, ctx);
      } catch (e) {
        if (this.warnings.length < 20) this.warnings.push(`${node.name} (${node.id}): ${String(e)}`);
      }

      if ('children' in node) {
        const childCtx: Ctx = isPage
          ? ctx
          : {
              ...ctx,
              insideInstance: ctx.insideInstance || node.type === 'INSTANCE',
              chain: { name: node.name, parent: ctx.chain },
            };
        const children = (node as ChildrenMixin).children;
        // Push in reverse so traversal order matches the layers panel.
        for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], ctx: childCtx });
      }

      if (++this.visited % YIELD_EVERY === 0) {
        this.onProgress(this.visited, ctx.page.name);
        await yieldToMain();
      }
    }
  }
}

/** Builds the starting context for a selected node by reading its real ancestors. */
function contextFor(node: SceneNode, page: PageNode): Ctx {
  const ancestors: BaseNode[] = [];
  for (let p = node.parent; p && p.type !== 'PAGE' && p.type !== 'DOCUMENT'; p = p.parent) ancestors.unshift(p);
  let ctx: Ctx = { page, hidden: false, insideInstance: false, chain: null };
  for (const a of ancestors) {
    ctx = {
      page,
      hidden: ctx.hidden || (a as SceneNode).visible === false,
      insideInstance: ctx.insideInstance || a.type === 'INSTANCE',
      chain: { name: a.name, parent: ctx.chain },
    };
  }
  return ctx;
}

export async function scan(scope: ScanScope, onProgress: ProgressFn, rootIds?: string[]): Promise<ScanOutput> {
  // Include hidden layers and their descendants inside instances.
  figma.skipInvisibleInstanceChildren = false;
  const c = new Collector(onProgress);

  if (scope === 'selection') {
    let page = figma.currentPage;
    let roots: readonly SceneNode[] = page.selection;
    if (rootIds) {
      const found = await Promise.all(rootIds.map((id) => figma.getNodeByIdAsync(id)));
      roots = found.filter((n): n is SceneNode => !!n && n.type !== 'PAGE' && n.type !== 'DOCUMENT');
      let p: BaseNode | null = roots[0] || null;
      while (p && p.type !== 'PAGE') p = p.parent;
      if (p) page = p as PageNode;
    }
    if (roots.length === 0) throw new Error('선택된 레이어가 없습니다.');
    for (const node of roots) await c.walk(node, contextFor(node, page));
    return { refs: c.refs, nodes: c.nodes, visited: c.visited, warnings: c.warnings, rootIds: roots.map((n) => n.id) };
  } else {
    const pages = scope === 'all' ? figma.root.children : [figma.currentPage];
    for (const page of pages) {
      onProgress(c.visited, page.name);
      if (scope === 'all') await page.loadAsync();
      await c.walk(page, { page, hidden: false, insideInstance: false, chain: null });
    }
  }

  return { refs: c.refs, nodes: c.nodes, visited: c.visited, warnings: c.warnings };
}

/**
 * Re-inspects just the given nodes (not their children), with hidden / inside-instance state
 * recomputed from their current ancestors. Nodes that no longer exist are listed in `missing`.
 */
export async function scanNodes(nodeIds: string[]): Promise<ScanOutput & { missing: string[] }> {
  figma.skipInvisibleInstanceChildren = false;
  const c = new Collector(() => {});
  const missing: string[] = [];
  for (const id of nodeIds) {
    const node = await figma.getNodeByIdAsync(id);
    let page: BaseNode | null = node;
    while (page && page.type !== 'PAGE') page = page.parent;
    if (!node || !page) {
      missing.push(id);
      continue;
    }
    let ctx: Ctx;
    if (node.type === 'PAGE') {
      ctx = { page: node, hidden: false, insideInstance: false, chain: null };
    } else {
      const base = contextFor(node as SceneNode, page as PageNode);
      ctx = { ...base, hidden: base.hidden || (node as SceneNode).visible === false };
    }
    try {
      c.inspect(node, ctx);
    } catch (e) {
      c.warnings.push(`${node.name} (${node.id}): ${String(e)}`);
    }
    c.visited++;
  }
  return { refs: c.refs, nodes: c.nodes, visited: c.visited, warnings: c.warnings, missing };
}
