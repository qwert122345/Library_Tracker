// Gathers what the pure matcher/planner need from Figma, and caches it per target collection.

import type { NodeInfo, RawRef } from '../types';
import { readBoundVariableId, readExplicitMode } from './bindings';
import { instanceLevels } from './instances';
import { matchModes, matchVariables } from './matcher';
import { bindingKey, planSwap } from './planner';
import type {
  LevelFact,
  ModeInfo,
  ModeMatch,
  SourceBinding,
  SourceVar,
  SwapPlan,
  SwapPreview,
  SwapRequest,
  SwapOp,
  SwapSourceInfo,
  SwapTargetOption,
  TargetVar,
  VarMatch,
} from './types';
import { UNBIND_KEY, UNBIND_MODE, UNBIND_VAR_NAME } from './types';

/** Target keys for collections of the open file; library targets use the teamLibrary key. */
const LOCAL_PREFIX = 'local:';
const LOCAL_LIBRARY_NAME = 'Local (this file)';

export interface ScanState {
  refs: RawRef[];
  nodes: Map<string, NodeInfo>;
}

interface TargetInfo {
  vars: TargetVar[];
  /** Resolved lazily: needs a variable import because teamLibrary exposes no modes. */
  collection: VariableCollection | null;
  modes: ModeInfo[];
  modeLookupError: string | null;
}

export interface PreparedSwap {
  preview: SwapPreview;
  plan: SwapPlan;
  sourceCollection: VariableCollection | null;
  targetCollection: VariableCollection | null;
}

export class SwapSession {
  private targets = new Map<string, Promise<TargetInfo>>();
  private sourceVars = new Map<string, SourceVar | null>();
  private mains = new Map<string, Promise<ComponentNode | null>>();
  private facts = new Map<string, Promise<LevelFact[]>>();

  constructor(private scan: ScanState) {}

  /** Main component of an instance; its page is loaded so its subtree can be read and edited. */
  private mainOf(instanceId: string): Promise<ComponentNode | null> {
    let p = this.mains.get(instanceId);
    if (!p) {
      p = (async () => {
        const inst = await figma.getNodeByIdAsync(instanceId);
        if (!inst || inst.type !== 'INSTANCE') return null;
        const main = await inst.getMainComponentAsync();
        if (main && !main.remote) await loadPageOf(main);
        return main;
      })().catch(() => null);
      this.mains.set(instanceId, p);
    }
    return p;
  }

  /**
   * Per-level facts for one instance-child binding, innermost level first. A corresponding node only
   * counts if it exists, has the same type, and really sits inside that main component — otherwise
   * the planner falls back to an override instead of guessing.
   */
  private levelFacts(b: SourceBinding, sourceCollectionId: string): Promise<LevelFact[]> {
    const key = bindingKey(b.nodeId, b.loc);
    let p = this.facts.get(key);
    if (!p) {
      p = (async () => {
        const info = this.scan.nodes.get(b.nodeId);
        const out: LevelFact[] = [];
        for (const level of instanceLevels(b.nodeId)) {
          const main = await this.mainOf(level.instanceId);
          const fact: LevelFact = {
            instanceId: level.instanceId,
            mainId: main ? main.id : null,
            mainName: main ? componentName(main) : null,
            remote: main ? main.remote : true,
            correspondingId: null,
            correspondingName: null,
            hasSource: false,
          };
          if (main && !main.remote) {
            const node = await figma.getNodeByIdAsync(level.correspondingId).catch(() => null);
            if (node && info && node.type === info.type && isInside(node, main.id)) {
              fact.correspondingId = node.id;
              fact.correspondingName = node.name;
              fact.hasSource =
                b.loc.t === 'explicitMode'
                  ? readExplicitMode(node, sourceCollectionId) !== null
                  : readBoundVariableId(node, b.loc) === b.variableId;
              const modes = (node as any).explicitVariableModes;
              if (modes && Object.keys(modes).length) fact.explicitModes = { ...modes };
            }
          }
          out.push(fact);
        }
        return out;
      })();
      this.facts.set(key, p);
    }
    return p;
  }

  private bindingsOf(collectionId: string): SourceBinding[] {
    return this.scan.refs
      .filter((r) => r.collectionId === collectionId)
      .map((r) => ({ nodeId: r.nodeId, loc: r.loc, detail: r.detail, variableId: r.variableId, modeId: r.modeId }));
  }

  async open(collectionId: string): Promise<SwapSourceInfo> {
    const collection = await figma.variables.getVariableCollectionByIdAsync(collectionId);
    const libs = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync();
    // teamLibrary never lists the open file's own collections, so add them separately.
    const locals = await figma.variables.getLocalVariableCollectionsAsync();
    const localKeys = new Set(locals.map((c) => c.key));
    const own = collection ? libs.find((l) => l.key === collection.key) : undefined;
    const byName = (a: SwapTargetOption, b: SwapTargetOption) => a.libraryName.localeCompare(b.libraryName) || a.name.localeCompare(b.name);
    return {
      collectionId,
      collectionName: collection ? collection.name : collectionId,
      libraryName: own ? own.libraryName : collection && !collection.remote ? LOCAL_LIBRARY_NAME : 'Unknown library (remote)',
      targets: [
        ...locals
          .filter((c) => c.id !== collectionId)
          .map((c) => ({ key: LOCAL_PREFIX + c.id, name: c.name, libraryName: LOCAL_LIBRARY_NAME }))
          .sort(byName),
        ...libs
          .filter((l) => (!collection || l.key !== collection.key) && !localKeys.has(l.key))
          .map((l) => ({ key: l.key, name: l.name, libraryName: l.libraryName }))
          .sort(byName),
      ],
    };
  }

  private async loadSourceVars(bindings: SourceBinding[]): Promise<SourceVar[]> {
    const ids = Array.from(new Set(bindings.filter((b) => b.variableId).map((b) => b.variableId!)));
    const out: SourceVar[] = [];
    for (const id of ids) {
      if (!this.sourceVars.has(id)) {
        const v = await figma.variables.getVariableByIdAsync(id).catch(() => null);
        this.sourceVars.set(id, v ? { id, name: v.name, resolvedType: v.resolvedType } : null);
      }
      const sv = this.sourceVars.get(id);
      if (sv) out.push(sv);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  private loadTarget(key: string): Promise<TargetInfo> {
    let p = this.targets.get(key);
    if (!p) {
      p = key.startsWith(LOCAL_PREFIX) ? loadLocalTarget(key.slice(LOCAL_PREFIX.length)) : figma.teamLibrary
        .getVariablesInLibraryCollectionAsync(key)
        .then((vars): TargetInfo => ({
          vars: vars.map((v) => ({ key: v.key, name: v.name, resolvedType: v.resolvedType })),
          collection: null,
          modes: [],
          modeLookupError: null,
        }));
      this.targets.set(key, p);
    }
    return p;
  }

  /**
   * Imports one target variable to reach the target VariableCollection (for its modes and for
   * setExplicitVariableModeForCollection). Prefers variables that will be imported anyway.
   */
  private async ensureTargetCollection(info: TargetInfo, preferred: TargetVar[]) {
    if (info.collection || info.modeLookupError) return;
    const candidates = [...preferred, ...info.vars].filter((v, i, a) => a.indexOf(v) === i).slice(0, 5);
    let lastError = '대상 컬렉션에 변수가 없음';
    for (const candidate of candidates) {
      try {
        const v = await figma.variables.importVariableByKeyAsync(candidate.key);
        const coll = await figma.variables.getVariableCollectionByIdAsync(v.variableCollectionId);
        if (coll) {
          info.collection = coll;
          info.modes = coll.modes.map((m) => ({ modeId: m.modeId, name: m.name }));
          return;
        }
      } catch (e) {
        lastError = String(e);
      }
    }
    info.modeLookupError = `대상 모드를 불러오지 못했습니다: ${lastError}`;
  }

  async prepare(request: SwapRequest): Promise<PreparedSwap> {
    const bindings = this.bindingsOf(request.sourceCollectionId);
    const sourceCollection = await figma.variables.getVariableCollectionByIdAsync(request.sourceCollectionId);
    const sources = await this.loadSourceVars(bindings);
    const unbind = request.targetKey === UNBIND_KEY;
    const target = unbind ? unbindTarget() : await this.loadTarget(request.targetKey);
    const varMatches = unbind ? unbindVars(sources, request.varOverrides) : matchVariables(sources, target.vars, request.varOverrides);

    const usedModeIds = Array.from(new Set(bindings.filter((b) => b.loc.t === 'explicitMode').map((b) => b.modeId!)));
    if (usedModeIds.length && !unbind) {
      await this.ensureTargetCollection(target, varMatches.filter((m) => m.target).map((m) => m.target!));
    }
    const sourceModes: ModeInfo[] = usedModeIds.map((id) => {
      const m = sourceCollection && sourceCollection.modes.find((x) => x.modeId === id);
      return { modeId: id, name: m ? m.name : id };
    });
    const modeMatches = unbind ? unbindModes(sourceModes, request.modeOverrides) : matchModes(sourceModes, target.modes, request.modeOverrides);

    const instanceFacts: Record<string, LevelFact[]> = {};
    if (request.includeInstances) {
      for (const b of bindings) {
        const node = this.scan.nodes.get(b.nodeId);
        if (node && node.insideInstance) {
          instanceFacts[bindingKey(b.nodeId, b.loc)] = await this.levelFacts(b, request.sourceCollectionId);
        }
      }
    }

    const plan = planSwap({
      bindings,
      includeInstances: request.includeInstances,
      includeOverrides: request.includeOverrides,
      instanceFacts,
      nodes: this.scan.nodes,
      varMatches,
      modeMatches,
      targetCollectionId: target.collection ? target.collection.id : null,
      targetModes: target.modes,
    });

    const empty = { nodes: 0, bindings: 0, insideInstanceNodes: 0 };
    return {
      plan,
      sourceCollection,
      targetCollection: target.collection,
      preview: {
        request,
        targetVars: target.vars,
        targetModes: target.modes,
        modeLookupError: target.modeLookupError,
        varRows: varMatches.map((m) => ({ ...m, ...(plan.varStats[m.source.id] || empty) })),
        modeRows: modeMatches.map((m) => ({ ...m, nodes: plan.modeStats[m.source.modeId] || 0 })),
        summary: plan.summary,
        skipped: plan.skipped,
        keptModes: plan.ops
          .filter((o): o is Extract<SwapOp, { kind: 'mode' }> => o.kind === 'mode' && !!o.keepExisting)
          .map((o) => ({ nodeId: o.nodeId, nodeName: o.nodeName, from: o.source.name, to: o.keepExisting!.name })),
        originalGroups: plan.originalGroups,
        overrides: plan.overrides,
      },
    };
  }
}

function unbindTarget(): TargetInfo {
  return { vars: [], collection: null, modes: [UNBIND_MODE], modeLookupError: null };
}

/** Every source variable is unbound unless the user chose to skip it (override null). */
function unbindVars(sources: SourceVar[], overrides: Record<string, string | null>): VarMatch[] {
  return sources.map((source) =>
    overrides[source.id] === null
      ? { source, target: null, how: 'skip', sameNameOtherType: null }
      : { source, target: { key: UNBIND_KEY, name: UNBIND_VAR_NAME, resolvedType: source.resolvedType }, how: 'auto', sameNameOtherType: null },
  );
}

function unbindModes(sources: ModeInfo[], overrides: Record<string, string | null>): ModeMatch[] {
  return sources.map((source) =>
    overrides[source.modeId] === null ? { source, target: null, how: 'skip' } : { source, target: UNBIND_MODE, how: 'auto' },
  );
}

/** A local collection is already in the file: variables and modes are read directly, nothing is imported. */
async function loadLocalTarget(collectionId: string): Promise<TargetInfo> {
  const coll = await figma.variables.getVariableCollectionByIdAsync(collectionId);
  if (!coll) throw new Error('로컬 대상 컬렉션을 찾을 수 없습니다');
  const vars: TargetVar[] = [];
  for (const id of coll.variableIds) {
    const v = await figma.variables.getVariableByIdAsync(id);
    if (v) vars.push({ key: v.key, name: v.name, resolvedType: v.resolvedType, id: v.id });
  }
  return {
    vars,
    collection: coll,
    modes: coll.modes.map((m) => ({ modeId: m.modeId, name: m.name })),
    modeLookupError: null,
  };
}

function componentName(main: ComponentNode): string {
  return main.parent && main.parent.type === 'COMPONENT_SET' ? `${main.parent.name} / ${main.name}` : main.name;
}

function isInside(node: BaseNode, ancestorId: string): boolean {
  for (let p = node.parent; p; p = p.parent) if (p.id === ancestorId) return true;
  return false;
}

/** dynamic-page: a main component on another page must have its page loaded before edits. */
export async function loadPageOf(node: BaseNode): Promise<void> {
  let p: BaseNode | null = node;
  while (p && p.type !== 'PAGE') p = p.parent;
  if (p) await (p as PageNode).loadAsync();
}
