// Data shapes for the variable swap flow (matcher → planner → applier).

import type { BindingLoc, NodeInfo } from '../types';

/**
 * Pseudo target that unbinds instead of swapping: variable bindings are detached (the node keeps
 * its current value) and explicit modes of the source collection are cleared.
 */
export const UNBIND_KEY = '__unbind__';
export const UNBIND_VAR_NAME = '바인딩 해제';
export const UNBIND_MODE: ModeInfo = { modeId: UNBIND_KEY, name: '모드 지정 해제 (상위 모드 상속)' };

export interface SourceVar {
  id: string;
  name: string;
  resolvedType: VariableResolvedDataType;
}

/** A variable in the target library collection, from teamLibrary (not imported yet). */
export interface TargetVar {
  key: string;
  name: string;
  resolvedType: VariableResolvedDataType;
  /** Set for variables of a local (this file) collection: bound directly, no library import. */
  id?: string;
}

export interface ModeInfo {
  modeId: string;
  name: string;
}

/** User choices from the mapping table. `null` = skip; absent = use auto match. */
export type Overrides = Record<string, string | null>;

export type MatchHow = 'auto' | 'manual' | 'skip' | 'none';

export interface VarMatch {
  source: SourceVar;
  target: TargetVar | null;
  how: MatchHow;
  /** A target with the same name exists but its resolvedType differs. */
  sameNameOtherType: VariableResolvedDataType | null;
}

export interface ModeMatch {
  source: ModeInfo;
  target: ModeInfo | null;
  how: MatchHow;
}

/** One binding of the source collection, as found by the scan. */
export interface SourceBinding {
  nodeId: string;
  loc: BindingLoc;
  /** Human-readable location from the scan, e.g. "fills[0].color → bg/primary". */
  detail: string;
  variableId?: string;
  modeId?: string;
}

export type SkipReason = 'insideInstance' | 'unmatched' | 'style' | 'indirect' | 'unsupported';

export interface SkipItem {
  nodeId: string;
  nodeName: string;
  detail: string;
  reason: SkipReason;
  note: string;
}

/**
 * How an op reaches the binding:
 * - direct: the scanned node itself (not inside an instance)
 * - original: a node inside a local main component, fixing every instance that inherits it
 * - override: an instance child, written as an instance override
 */
export type SwapVia = 'direct' | 'original' | 'override';

/** An instance-side binding to re-check after its main component was fixed. */
export interface FollowUp {
  nodeId: string;
  nodeName: string;
  detail: string;
  loc: BindingLoc;
}

interface OpBase {
  nodeId: string;
  nodeName: string;
  detail: string;
  via: SwapVia;
  /** For 'original': the main component being edited. */
  component?: { id: string; name: string };
  /** For 'original': instances (at the matched level) that use this main component. */
  instanceIds?: string[];
  /** For 'original': instance children to re-check; still-source ones become overrides. */
  followUps: FollowUp[];
  /** For 'override': why the original could not be fixed instead. */
  why?: string;
}

export type SwapOp =
  | (OpBase & {
      kind: 'binding';
      loc: BindingLoc;
      sourceVariableId: string;
      target: TargetVar;
    })
  | (OpBase & {
      kind: 'mode';
      source: ModeInfo;
      target: ModeInfo;
      /** Node already pins a different target mode: keep it, only clear the source mode. */
      keepExisting: ModeInfo | null;
    });

/** What the session found at one instance level, innermost first (see instances.ts). */
export interface LevelFact {
  instanceId: string;
  mainId: string | null;
  mainName: string | null;
  remote: boolean;
  /** Set only when the corresponding node was found for certain (local main, same type, inside it). */
  correspondingId: string | null;
  correspondingName: string | null;
  /** The corresponding node still holds the source variable / source explicit mode at this loc. */
  hasSource: boolean;
  explicitModes?: Record<string, string>;
}

export interface OriginalGroup {
  componentId: string;
  componentName: string;
  bindings: number;
  instances: number;
}

export interface OverrideItem {
  nodeId: string;
  nodeName: string;
  detail: string;
  why: string;
}

export interface PlanSummary {
  bindings: number;
  nodes: number;
  unmatched: number;
  insideInstance: number;
  keptModes: number;
  /** style / indirect alias / unsupported binding types */
  otherSkipped: number;
  originalComponents: number;
  originalBindings: number;
  overrideBindings: number;
  overrideNodes: number;
}

export interface VarStat {
  nodes: number;
  bindings: number;
  insideInstanceNodes: number;
}

export interface SwapPlan {
  ops: SwapOp[];
  skipped: SkipItem[];
  summary: PlanSummary;
  varStats: Record<string, VarStat>;
  modeStats: Record<string, number>;
  originalGroups: OriginalGroup[];
  overrides: OverrideItem[];
}

export interface PlanInput {
  bindings: SourceBinding[];
  nodes: Map<string, NodeInfo>;
  varMatches: VarMatch[];
  modeMatches: ModeMatch[];
  /** Imported target collection (null when its modes could not be looked up). */
  targetCollectionId: string | null;
  targetModes: ModeInfo[];
  includeInstances: boolean;
  includeOverrides: boolean;
  /** Keyed by bindingKey(nodeId, loc); only present for instance children when includeInstances. */
  instanceFacts: Record<string, LevelFact[]>;
}

// ---- UI-facing payloads ----

export interface SwapRequest {
  sourceCollectionId: string;
  targetKey: string;
  varOverrides: Overrides;
  modeOverrides: Overrides;
  /** "인스턴스 내부 포함" checkbox. */
  includeInstances: boolean;
  /** Override group checkbox (only meaningful with includeInstances). */
  includeOverrides: boolean;
}

export interface SwapTargetOption {
  key: string;
  name: string;
  libraryName: string;
}

export interface SwapSourceInfo {
  collectionId: string;
  collectionName: string;
  libraryName: string;
  targets: SwapTargetOption[];
}

export interface SwapPreview {
  request: SwapRequest;
  targetVars: TargetVar[];
  targetModes: ModeInfo[];
  modeLookupError: string | null;
  varRows: Array<VarMatch & VarStat>;
  modeRows: Array<ModeMatch & { nodes: number }>;
  summary: PlanSummary;
  skipped: SkipItem[];
  /** Mode ops where the node's existing target mode wins over the mapped one. */
  keptModes: Array<{ nodeId: string; nodeName: string; from: string; to: string }>;
  originalGroups: OriginalGroup[];
  overrides: OverrideItem[];
}

export interface OpResult {
  nodeId: string;
  nodeName: string;
  detail: string;
  via: SwapVia;
  componentId?: string;
  componentName?: string;
  /** For 'original' results: instances using that main component. */
  instanceIds?: string[];
  reason?: string;
}

export interface SwapReport {
  succeeded: OpResult[];
  failed: OpResult[];
  keptModes: Array<OpResult & { from: string; to: string }>;
  skipped: SkipItem[];
  importFailures: Array<{ name: string; key: string; reason: string }>;
  /** Instance bindings that picked up the target variable from the fixed main component. */
  resolvedViaOriginal: number;
  /** Nodes still referencing the source collection after the automatic re-scan. */
  remainingNodes: number;
}
