import { collectAliases } from './scanner';
import type { ScanOutput } from './scanner';
import { compareNodeRefs, rankGroup } from './ranking';
import type { CollectionGroup, LibraryGroup, LibrarySource, NodeRef, RawRef } from './types';

const UNKNOWN_LIBRARY = 'Unknown library (remote)';
const LOCAL_LIBRARY = 'Local (this file)';
const UNRESOLVED = 'Unresolved';
const MISSING_COLLECTION = '__missing__';

/** Memoizes async lookups by ID so each variable/collection/style is fetched once per scan. */
function memo<T>(fetch: (id: string) => Promise<T | null>) {
  const cache = new Map<string, Promise<T | null>>();
  return (id: string) => {
    let p = cache.get(id);
    if (!p) {
      p = fetch(id).catch(() => null);
      cache.set(id, p);
    }
    return p;
  };
}

/** Ties keep input (traversal) order even if the sandbox's Array.sort isn't stable. */
function stableSort<T>(items: T[], compare: (a: T, b: T) => number): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => compare(a.item, b.item) || a.index - b.index)
    .map((x) => x.item);
}

export class Resolver {
  readonly warnings: string[] = [];
  /** Every reference resolved to a collectionId; the swap flow plans from these. */
  refs: RawRef[] = [];

  private getVariable = memo((id) => figma.variables.getVariableByIdAsync(id));
  private getCollection = memo((id) => figma.variables.getVariableCollectionByIdAsync(id));
  private getStyle = memo((id) => figma.getStyleByIdAsync(id));
  private libraryByKey = new Map<string, string>();

  async loadLibraries() {
    try {
      const libs = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync();
      for (const lib of libs) this.libraryByKey.set(lib.key, lib.libraryName);
    } catch (e) {
      this.warnings.push(`팀 라이브러리 목록을 가져오지 못했습니다: ${String(e)}`);
    }
  }

  /** Replaces style refs with one variable ref per variable bound inside the style. */
  private async expandStyles(refs: RawRef[]): Promise<RawRef[]> {
    const out: RawRef[] = [];
    for (const ref of refs) {
      if (!ref.styleId) {
        out.push(ref);
        continue;
      }
      const style = await this.getStyle(ref.styleId);
      if (!style) continue;
      const s = style as any;
      const source = { paints: s.paints, effects: s.effects, layoutGrids: s.layoutGrids, boundVariables: s.boundVariables };
      collectAliases(source, '', (variableId, path) => {
        out.push({
          nodeId: ref.nodeId,
          kind: 'style',
          detail: `${ref.detail} style "${style.name}" → ${path.replace(/\.boundVariables/g, '')}`,
          loc: { t: 'style' },
          variableId,
        });
      });
    }
    return out;
  }

  /** Resolves every ref to a collectionId, adding 1-level indirect alias refs. */
  private async toCollectionRefs(refs: RawRef[]): Promise<RawRef[]> {
    const out: RawRef[] = [];
    for (const ref of refs) {
      if (ref.collectionId) {
        out.push(ref);
        continue;
      }
      const variable = await this.getVariable(ref.variableId!);
      if (!variable) {
        out.push({ ...ref, collectionId: MISSING_COLLECTION, detail: `${ref.detail} (variable ${ref.variableId})` });
        continue;
      }
      out.push({ ...ref, collectionId: variable.variableCollectionId, detail: `${ref.detail} → ${variable.name}` });

      // Follow aliases one level: values in any mode that point at another collection.
      const aliasIds = new Set<string>();
      try {
        collectAliases(variable.valuesByMode, '', (id) => aliasIds.add(id));
      } catch {
        // valuesByMode can be unavailable for some remote variables.
      }
      let via: string | null = null;
      for (const aliasId of aliasIds) {
        const target = await this.getVariable(aliasId);
        if (!target || target.variableCollectionId === variable.variableCollectionId) continue;
        // Same-named collections of different library versions look identical, so name the one in between.
        if (via === null) {
          const coll = await this.getCollection(variable.variableCollectionId);
          via = coll ? `${this.classify(coll).libraryName} / ${coll.name}` : variable.variableCollectionId;
        }
        out.push({
          nodeId: ref.nodeId,
          kind: 'indirect alias',
          detail: `${ref.detail} → ${variable.name} [${via}] ⇢ ${target.name}`,
          loc: { t: 'indirect' },
          collectionId: target.variableCollectionId,
        });
      }
    }
    return out;
  }

  private classify(collection: VariableCollection | null): { libraryName: string; source: LibrarySource } {
    if (!collection) return { libraryName: UNRESOLVED, source: 'unresolved' };
    if (!collection.remote) return { libraryName: LOCAL_LIBRARY, source: 'local' };
    const lib = this.libraryByKey.get(collection.key);
    return lib ? { libraryName: lib, source: 'library' } : { libraryName: UNKNOWN_LIBRARY, source: 'unknown-remote' };
  }

  async resolve(scan: ScanOutput, onProgress: (done: number) => void): Promise<LibraryGroup[]> {
    await this.loadLibraries();
    const expanded = await this.expandStyles(scan.refs);
    const refs = await this.toCollectionRefs(expanded);
    this.refs = refs;

    // collectionId -> nodeId -> NodeRef
    const byCollection = new Map<string, Map<string, NodeRef>>();
    let done = 0;
    for (const ref of refs) {
      const info = scan.nodes.get(ref.nodeId);
      if (!info) continue;
      let nodes = byCollection.get(ref.collectionId!);
      if (!nodes) byCollection.set(ref.collectionId!, (nodes = new Map()));
      let nodeRef = nodes.get(ref.nodeId);
      if (!nodeRef) nodes.set(ref.nodeId, (nodeRef = { ...info, kinds: [], details: [], group: 0 }));
      if (nodeRef.kinds.indexOf(ref.kind) < 0) nodeRef.kinds.push(ref.kind);

      let detail = ref.detail;
      if (ref.kind === 'explicit mode') {
        const coll = await this.getCollection(ref.collectionId!);
        const mode = coll && coll.modes.find((m) => m.modeId === ref.modeId);
        detail = `explicit mode: ${mode ? mode.name : ref.modeId}`;
      }
      if (nodeRef.details.indexOf(detail) < 0) nodeRef.details.push(detail);
      if (++done % 500 === 0) onProgress(done);
    }

    const libraries = new Map<string, LibraryGroup>();
    for (const [collectionId, nodes] of byCollection) {
      for (const n of nodes.values()) n.group = rankGroup(n);
      const coll = collectionId === MISSING_COLLECTION ? null : await this.getCollection(collectionId);
      const { libraryName, source } = this.classify(coll);
      let lib = libraries.get(libraryName);
      if (!lib) libraries.set(libraryName, (lib = { libraryName, source, collections: [] }));
      const group: CollectionGroup = {
        collectionId,
        collectionName: coll
          ? coll.name
          : collectionId === MISSING_COLLECTION
            ? 'Missing variables'
            : `Unknown collection (${collectionId})`,
        remote: coll ? coll.remote : true,
        key: coll ? coll.key : null,
        modes: coll ? coll.modes.map((m) => m.name) : [],
        nodes: stableSort(Array.from(nodes.values()), compareNodeRefs),
      };
      lib.collections.push(group);
    }

    const sourceOrder: LibrarySource[] = ['library', 'unknown-remote', 'local', 'unresolved'];
    const result = Array.from(libraries.values());
    for (const lib of result) lib.collections.sort((a, b) => a.collectionName.localeCompare(b.collectionName));
    result.sort(
      (a, b) =>
        sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source) || a.libraryName.localeCompare(b.libraryName),
    );
    return result;
  }
}
