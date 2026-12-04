// Shared data shapes between the scanner, resolver and UI.

import type { SwapPreview, SwapReport, SwapRequest, SwapSourceInfo } from './swap/types';

export type ScanScope = 'page' | 'all' | 'selection';

/** How a node ends up holding a collection. */
export type RefKind =
  | 'property' // node.boundVariables.<field> (width, itemSpacing, cornerRadius, opacity...)
  | 'fills'
  | 'strokes'
  | 'effects'
  | 'layoutGrids'
  | 'componentProperty'
  | 'text segment'
  | 'explicit mode'
  | 'style'
  | 'indirect alias';

/** Where exactly a binding lives on a node, precise enough to rewrite it. */
export type BindingLoc =
  | { t: 'field'; field: VariableBindableNodeField }
  | { t: 'paint'; field: 'fills' | 'strokes'; index: number }
  | { t: 'gradientStop'; field: 'fills' | 'strokes'; index: number; stop: number }
  | { t: 'effect'; index: number; field: VariableBindableEffectField }
  | { t: 'grid'; index: number; field: VariableBindableLayoutGridField }
  | { t: 'componentProperty'; name: string }
  | { t: 'textRange'; start: number; end: number; field: VariableBindableTextField }
  | { t: 'textRangeFill'; start: number; end: number; index: number }
  | { t: 'explicitMode' }
  | { t: 'style' }
  | { t: 'indirect' }
  /** Found but no setter exists (e.g. an unrecognised path). */
  | { t: 'unsupported'; why: string };

/** A single raw reference found during traversal, before IDs are resolved. */
export interface RawRef {
  nodeId: string;
  kind: RefKind;
  /** Human-readable location, e.g. "fills[0].color" or "fill style: Primary/500". */
  detail: string;
  loc: BindingLoc;
  /** Exactly one of these is set. Style refs are expanded into variable refs by the resolver. */
  variableId?: string;
  collectionId?: string;
  styleId?: string;
  /** For 'explicit mode' refs: the mode pinned on the node. */
  modeId?: string;
}

/** Per-node facts captured once during traversal. */
export interface NodeInfo {
  id: string;
  name: string;
  type: string;
  pageId: string;
  pageName: string;
  /** Ancestor names below the page, outermost first. */
  path: string[];
  /** The node itself or an ancestor has visible === false. */
  hidden: boolean;
  /** Some ancestor is an INSTANCE (the node lives inside instance content). */
  insideInstance: boolean;
  /** node.explicitVariableModes at scan time (only when non-empty). */
  explicitModes?: Record<string, string>;
}

export interface NodeRef extends NodeInfo {
  kinds: RefKind[];
  details: string[];
  /** rankGroup() bucket; index into ScanResult.groupLabels. */
  group: number;
}

export type LibrarySource = 'library' | 'unknown-remote' | 'local' | 'unresolved';

export interface CollectionGroup {
  collectionId: string;
  collectionName: string;
  remote: boolean;
  key: string | null;
  modes: string[];
  nodes: NodeRef[];
}

export interface LibraryGroup {
  libraryName: string;
  source: LibrarySource;
  collections: CollectionGroup[];
}

export interface ScanResult {
  scope: ScanScope;
  nodesVisited: number;
  durationMs: number;
  libraries: LibraryGroup[];
  groupLabels: string[];
  /** Group of nodes that only reach a collection via an alias; collapsed and left out of counts. */
  indirectGroup: number;
  warnings: string[];
}

// ---- Messages ----

export type UiToPlugin =
  | { type: 'scan'; scope: ScanScope }
  | { type: 'focus-node'; nodeId: string }
  | { type: 'notify'; message: string }
  | { type: 'rescan-collection'; collectionId: string }
  | { type: 'swap-open'; collectionId: string }
  | { type: 'swap-plan'; request: SwapRequest }
  | { type: 'swap-apply'; request: SwapRequest };

export type PluginToUi =
  | { type: 'progress'; phase: 'loading' | 'scanning' | 'resolving'; visited: number; label: string }
  | { type: 'result'; result: ScanResult }
  | { type: 'error'; message: string }
  | { type: 'rescan-result'; result: ScanResult; collectionId: string; before: number; after: number }
  | { type: 'swap-source'; source: SwapSourceInfo }
  | { type: 'swap-preview'; preview: SwapPreview }
  | { type: 'swap-progress'; done: number; total: number }
  | { type: 'swap-report'; report: SwapReport }
  | { type: 'swap-error'; message: string };
