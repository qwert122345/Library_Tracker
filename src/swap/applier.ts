// Executes a swap plan. Each op is isolated: a failure is recorded and the run continues.

import type { BindingLoc } from '../types';
import { readBoundVariableId, readExplicitMode } from './bindings';
import type { PreparedSwap } from './session';
import { loadPageOf } from './session';
import type { FollowUp, ModeInfo, OpResult, SwapOp, SwapReport, TargetVar } from './types';
import { UNBIND_KEY } from './types';

const YIELD_EVERY = 25;
const IMPORT_HINT = '발행 시 숨김(hidden from publishing) 처리된 변수이거나 라이브러리가 비활성화되었을 수 있습니다';

class StaleBinding extends Error {
  constructor() {
    super('스캔 이후 바인딩이 바뀌었습니다 — 다시 스캔하세요');
  }
}

const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function replaceAt<T>(arr: ReadonlyArray<T>, index: number, value: T): T[] {
  const copy = arr.slice();
  copy[index] = value;
  return copy;
}

/** The stop bound to `variable`, or with its binding dropped (current color kept) when null. */
function withStopVariable(stop: ColorStop, variable: Variable | null): ColorStop {
  const { boundVariables, ...rest } = stop;
  return variable ? { ...rest, boundVariables: { color: figma.variables.createVariableAlias(variable) } } : rest;
}

export class SwapApplier {
  private imports = new Map<string, Promise<Variable>>();
  private loadedFonts = new Set<string>();
  readonly report: Omit<SwapReport, 'remainingNodes'> = {
    succeeded: [], failed: [], keptModes: [], skipped: [], importFailures: [], resolvedViaOriginal: 0,
  };

  constructor(private prepared: PreparedSwap) {
    this.report.skipped = prepared.plan.skipped.slice();
  }

  private importVariable(target: TargetVar): Promise<Variable> {
    let p = this.imports.get(target.key);
    if (!p) {
      p = target.id
        ? figma.variables.getVariableByIdAsync(target.id).then((v) => {
            if (!v) throw new Error('로컬 변수를 찾을 수 없습니다 (삭제되었을 수 있음)');
            return v;
          })
        : figma.variables.importVariableByKeyAsync(target.key);
      p.catch((e) => {
        this.report.importFailures.push({ name: target.name, key: target.key, reason: `${String(e)} — ${IMPORT_HINT}` });
      });
      this.imports.set(target.key, p);
    }
    return p;
  }

  /** setRange* and `characters` need the node's fonts loaded. */
  private async loadFonts(node: TextNode) {
    if (node.hasMissingFont) throw new Error('누락된 폰트가 있어 텍스트를 수정할 수 없습니다');
    if (!node.characters.length) return;
    for (const font of node.getRangeAllFontNames(0, node.characters.length)) {
      const id = `${font.family}::${font.style}`;
      if (this.loadedFonts.has(id)) continue;
      await figma.loadFontAsync(font);
      this.loadedFonts.add(id);
    }
  }

  /** Re-checks that `src` is still bound at `loc`, then rebinds it to `target` (null variable = unbind). */
  private async writeBinding(node: BaseNode, loc: BindingLoc, src: string, target: TargetVar) {
    if (readBoundVariableId(node, loc) !== src) throw new StaleBinding();
    let variable: Variable | null = null;
    if (target.key !== UNBIND_KEY) {
      try {
        variable = await this.importVariable(target);
      } catch (e) {
        throw new Error(`대상 변수 "${target.name}" import 실패: ${String(e)} — ${IMPORT_HINT}`);
      }
    }
    const n = node as any;

    switch (loc.t) {
      case 'field':
        if (node.type === 'TEXT' && loc.field === 'characters') await this.loadFonts(node);
        (node as SceneNode).setBoundVariable(loc.field, variable);
        return;
      case 'paint': {
        const paints: Paint[] = n[loc.field];
        const next = replaceAt(paints, loc.index, figma.variables.setBoundVariableForPaint(paints[loc.index] as SolidPaint, 'color', variable));
        if (loc.field === 'fills') await (node as MinimalFillsMixin).setFillsAsync(next);
        else await (node as MinimalStrokesMixin).setStrokesAsync(next);
        return;
      }
      case 'gradientStop': {
        // No helper exists (setBoundVariableForPaint is SOLID-only), so the stop's alias is written
        // into the paint directly and read back: if Figma drops it, this op fails instead of lying.
        const paints: Paint[] = n[loc.field];
        const paint = paints[loc.index] as GradientPaint;
        const stops = replaceAt(paint.gradientStops, loc.stop, withStopVariable(paint.gradientStops[loc.stop], variable));
        const next = replaceAt(paints, loc.index, { ...paint, gradientStops: stops } as Paint);
        if (loc.field === 'fills') await (node as MinimalFillsMixin).setFillsAsync(next);
        else await (node as MinimalStrokesMixin).setStrokesAsync(next);
        if (readBoundVariableId(node, loc) !== (variable ? variable.id : null)) {
          throw new Error('Figma가 그라디언트 stop 바인딩 변경을 반영하지 않았습니다');
        }
        return;
      }
      case 'effect': {
        const effects: ReadonlyArray<Effect> = n.effects;
        n.effects = replaceAt(effects, loc.index, figma.variables.setBoundVariableForEffect(effects[loc.index], loc.field, variable));
        return;
      }
      case 'grid': {
        const grids: ReadonlyArray<LayoutGrid> = n.layoutGrids;
        n.layoutGrids = replaceAt(grids, loc.index, figma.variables.setBoundVariableForLayoutGrid(grids[loc.index], loc.field, variable));
        return;
      }
      case 'componentProperty': {
        // A property can't hold "no value": unbinding writes the value it currently resolves to.
        const inst = node as InstanceNode;
        inst.setProperties({
          [loc.name]: variable ? figma.variables.createVariableAlias(variable) : inst.componentProperties[loc.name].value,
        });
        return;
      }
      case 'textRange':
        await this.loadFonts(node as TextNode);
        (node as TextNode).setRangeBoundVariable(loc.start, loc.end, loc.field, variable);
        return;
      case 'textRangeFill': {
        const text = node as TextNode;
        const fills = text.getRangeFills(loc.start, loc.end) as Paint[];
        await this.loadFonts(text);
        text.setRangeFills(
          loc.start,
          loc.end,
          replaceAt(fills, loc.index, figma.variables.setBoundVariableForPaint(fills[loc.index] as SolidPaint, 'color', variable)),
        );
        return;
      }
      default:
        // The planner never emits ops for style / indirect / unsupported locations.
        throw new Error(`지원하지 않는 바인딩 위치: ${loc.t}`);
    }
  }

  /** Pins the target mode (unless a different one is kept) and clears the source collection's mode. */
  private writeMode(node: BaseNode, target: ModeInfo, keepExisting: ModeInfo | null) {
    const { sourceCollection, targetCollection } = this.prepared;
    const unbind = target.modeId === UNBIND_KEY;
    if (!sourceCollection) throw new Error('소스 컬렉션을 찾을 수 없습니다');
    if (!targetCollection && !unbind) throw new Error('대상 컬렉션을 찾을 수 없습니다');
    if (readExplicitMode(node, sourceCollection.id) === null) throw new StaleBinding();
    const n = node as BaseNode & ExplicitVariableModesMixin;
    if (!keepExisting && targetCollection && !unbind) n.setExplicitVariableModeForCollection(targetCollection, target.modeId);
    n.clearExplicitVariableModeForCollection(sourceCollection);
  }

  /** Target mode already pinned on this node (differing from the mapped one), resolved at write time. */
  private existingTargetMode(node: BaseNode, mapped: ModeInfo): ModeInfo | null {
    const target = this.prepared.targetCollection;
    const id = target ? readExplicitMode(node, target.id) : null;
    if (!id || id === mapped.modeId) return null;
    return this.prepared.preview.targetModes.find((m) => m.modeId === id) || { modeId: id, name: id };
  }

  private record(op: SwapOp, base: OpResult, keep: ModeInfo | null, error?: unknown) {
    if (error !== undefined) {
      const reason = message(error);
      this.report.failed.push({ ...base, reason: base.via === 'override' ? `오버라이드 실패: ${reason}` : reason });
    } else if (op.kind === 'mode' && keep) {
      this.report.keptModes.push({ ...base, from: op.source.name, to: keep.name });
    } else {
      this.report.succeeded.push(base);
    }
  }

  private async applyOp(node: BaseNode | null, op: SwapOp) {
    const base: OpResult = {
      nodeId: op.nodeId,
      nodeName: op.nodeName,
      detail: op.kind === 'binding' ? `${op.detail} ⇒ ${op.target.name}` : `mode ${op.source.name} ⇒ ${op.target.name}`,
      via: op.via,
      componentId: op.component && op.component.id,
      componentName: op.component && op.component.name,
      instanceIds: op.instanceIds,
    };
    try {
      if (!node) throw new Error('노드를 찾을 수 없습니다 (삭제되었거나 다른 파일)');
      if (op.via === 'original') await loadPageOf(node);
      if (op.kind === 'binding') await this.writeBinding(node, op.loc, op.sourceVariableId, op.target);
      else this.writeMode(node, op.target, op.keepExisting);
      this.record(op, base, op.kind === 'mode' ? op.keepExisting : null);
    } catch (e) {
      this.record(op, base, null, e);
    }
    for (const f of op.followUps) await this.followUp(op, f);
  }

  /**
   * After fixing a main component, an instance child may still hold the source because it had its
   * own override. Only those get an instance override (if the override group is enabled).
   */
  private async followUp(op: SwapOp, f: FollowUp) {
    const node = await figma.getNodeByIdAsync(f.nodeId);
    const source = this.prepared.sourceCollection;
    const still =
      node &&
      (op.kind === 'binding'
        ? readBoundVariableId(node, f.loc) === op.sourceVariableId
        : !!source && readExplicitMode(node, source.id) !== null);
    if (!node || !still) {
      if (node) this.report.resolvedViaOriginal++;
      return;
    }

    if (!this.prepared.preview.request.includeOverrides) {
      this.report.skipped.push({
        nodeId: f.nodeId, nodeName: f.nodeName, detail: f.detail, reason: 'insideInstance',
        note: '원본 수정 후에도 인스턴스 오버라이드가 남아 건너뜀 (오버라이드 그룹 제외됨)',
      });
      return;
    }
    const base: OpResult = {
      nodeId: f.nodeId,
      nodeName: f.nodeName,
      detail: `${f.detail} ⇒ ${op.kind === 'binding' ? op.target.name : `mode ${op.target.name}`} (원본 수정 후에도 오버라이드가 남아 있었음)`,
      via: 'override',
    };
    let keep: ModeInfo | null = null;
    try {
      if (op.kind === 'binding') await this.writeBinding(node, f.loc, op.sourceVariableId, op.target);
      else this.writeMode(node, op.target, (keep = this.existingTargetMode(node, op.target)));
      this.record(op, base, keep);
    } catch (e) {
      this.record(op, base, null, e);
    }
  }

  async run(onProgress: (done: number, total: number) => void) {
    const ops = this.prepared.plan.ops;
    // Close any earlier undo step so this swap is exactly one Ctrl+Z.
    figma.commitUndo();

    const byNode = new Map<string, SwapOp[]>();
    for (const op of ops) {
      const list = byNode.get(op.nodeId);
      list ? list.push(op) : byNode.set(op.nodeId, [op]);
    }

    let done = 0;
    for (const [nodeId, nodeOps] of byNode) {
      const node = await figma.getNodeByIdAsync(nodeId);
      for (const op of nodeOps) {
        await this.applyOp(node, op);
        if (++done % YIELD_EVERY === 0) {
          onProgress(done, ops.length);
          await yieldToMain();
        }
      }
    }
    onProgress(done, ops.length);
    figma.commitUndo();
    return this.report;
  }
}
