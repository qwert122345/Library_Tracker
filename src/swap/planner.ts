// Builds a dry-run swap plan. Pure: reads only its input, never touches `figma`.

import type { BindingLoc, NodeInfo } from '../types';
import type {
  LevelFact,
  ModeInfo,
  OriginalGroup,
  PlanInput,
  SkipItem,
  SkipReason,
  SourceBinding,
  SwapOp,
  SwapPlan,
  TargetVar,
  VarStat,
} from './types';
import { UNBIND_KEY } from './types';

const SKIP_NOTES: Record<SkipReason, string> = {
  insideInstance: '인스턴스 내부라 건너뜀',
  unmatched: '매칭 안 돼서 건너뜀',
  style: '스타일 경유라 건너뜀',
  indirect: '간접 alias라 건너뜀 (다른 컬렉션 변수가 소스를 참조)',
  unsupported: '지원하지 않는 바인딩',
};

export const bindingKey = (nodeId: string, loc: BindingLoc) => `${nodeId}|${JSON.stringify(loc)}`;

function unswappable(loc: BindingLoc): { reason: SkipReason; note?: string } | null {
  if (loc.t === 'style') return { reason: 'style' };
  if (loc.t === 'indirect') return { reason: 'indirect' };
  if (loc.t === 'unsupported') return { reason: 'unsupported', note: loc.why };
  return null;
}

/** Innermost local level whose corresponding node still holds the source — the "original". */
function findOrigin(levels: LevelFact[]): LevelFact | null {
  return levels.find((l) => !l.remote && l.correspondingId && l.hasSource) || null;
}

/** Why no original could be fixed, for the override list. */
function overrideWhy(levels: LevelFact[]): string {
  if (!levels.length || levels.every((l) => !l.mainId)) return '메인 컴포넌트를 찾지 못함';
  const local = levels.filter((l) => l.mainId && !l.remote);
  if (!local.length) {
    const inner = levels.find((l) => l.mainName);
    return `원격 라이브러리 컴포넌트${inner ? ` (${inner.mainName})` : ''}`;
  }
  if (local.every((l) => !l.correspondingId)) return '로컬 메인에서 대응 노드를 확실히 찾지 못함';
  return '로컬 메인에는 소스 바인딩이 없음 (인스턴스 오버라이드)';
}

/** What to write for one binding, independent of where it is written. */
type Payload =
  | { kind: 'binding'; loc: BindingLoc; sourceVariableId: string; target: TargetVar }
  | { kind: 'mode'; source: ModeInfo; target: ModeInfo; keepExisting: ModeInfo | null };

export function planSwap(input: PlanInput): SwapPlan {
  const varMatch = new Map(input.varMatches.map((m) => [m.source.id, m]));
  const modeMatch = new Map(input.modeMatches.map((m) => [m.source.modeId, m]));
  const ops = new Map<string, SwapOp>();
  const skipped: SkipItem[] = [];
  const varNodes = new Map<string, { nodes: Set<string>; bindings: number; instanceNodes: Set<string> }>();
  const modeNodes = new Map<string, Set<string>>();

  /** Existing target mode on a node that differs from the mapped one → keep it. */
  const keptMode = (modes: Record<string, string> | undefined, mapped: ModeInfo): ModeInfo | null => {
    const id = input.targetCollectionId && modes ? modes[input.targetCollectionId] : undefined;
    if (!id || id === mapped.modeId) return null;
    return input.targetModes.find((m) => m.modeId === id) || { modeId: id, name: id };
  };

  /** Adds (or merges into) the op writing `payload` on `nodeId`. Dedupes main-component edits. */
  const addOp = (
    nodeId: string,
    nodeName: string,
    detail: string,
    loc: BindingLoc,
    payload: Payload,
    extra: Partial<SwapOp>,
  ): SwapOp => {
    const key = bindingKey(nodeId, loc);
    let op = ops.get(key);
    if (!op) {
      op = { nodeId, nodeName, detail, via: 'direct', followUps: [], ...payload, ...extra } as SwapOp;
      ops.set(key, op);
    }
    return op;
  };

  for (const b of input.bindings) {
    const node = input.nodes.get(b.nodeId);
    if (!node) continue;
    const skip = (reason: SkipReason, note?: string) =>
      skipped.push({ nodeId: node.id, nodeName: node.name, detail: b.detail, reason, note: note || SKIP_NOTES[reason] });

    const isMode = b.loc.t === 'explicitMode';
    if (isMode) {
      const set = modeNodes.get(b.modeId!) || new Set<string>();
      modeNodes.set(b.modeId!, set.add(node.id));
    } else if (b.variableId) {
      let stat = varNodes.get(b.variableId);
      if (!stat) varNodes.set(b.variableId, (stat = { nodes: new Set(), bindings: 0, instanceNodes: new Set() }));
      if (node.insideInstance) stat.instanceNodes.add(node.id);
      else if (!unswappable(b.loc)) {
        stat.nodes.add(node.id);
        stat.bindings++;
      }
    }

    // Unchanged behaviour when instance children are not included.
    if (node.insideInstance && !input.includeInstances) { skip('insideInstance'); continue; }
    const blocked = unswappable(b.loc);
    if (blocked) { skip(blocked.reason, blocked.note); continue; }

    // Resolve what to write.
    let payload: Payload;
    if (isMode) {
      const m = modeMatch.get(b.modeId!);
      if (!m || !m.target || (!input.targetCollectionId && m.target.modeId !== UNBIND_KEY)) {
        skip('unmatched', input.targetCollectionId ? '대상 모드 매칭 안 됨' : '대상 컬렉션 모드를 불러오지 못함');
        continue;
      }
      payload = { kind: 'mode', source: m.source, target: m.target, keepExisting: null };
    } else {
      const m = b.variableId ? varMatch.get(b.variableId) : undefined;
      if (!m || !m.target) { skip('unmatched', m && m.how === 'skip' ? '건너뛰기로 지정됨' : undefined); continue; }
      payload = { kind: 'binding', loc: b.loc, sourceVariableId: b.variableId!, target: m.target };
    }

    if (!node.insideInstance) {
      if (payload.kind === 'mode') payload.keepExisting = keptMode(node.explicitModes, payload.target);
      const op = addOp(node.id, node.name, b.detail, b.loc, payload, {});
      op.nodeName = node.name; // a direct scan of a main component wins naming over instance-derived ops
      continue;
    }

    planInstanceBinding(b, node, payload);
  }

  function planInstanceBinding(b: SourceBinding, node: NodeInfo, payload: Payload) {
    const levels = input.instanceFacts[bindingKey(b.nodeId, b.loc)] || [];
    const origin = findOrigin(levels);
    const followUp = { nodeId: node.id, nodeName: node.name, detail: b.detail, loc: b.loc };

    if (origin) {
      if (payload.kind === 'mode') payload.keepExisting = keptMode(origin.explicitModes, payload.target);
      const op = addOp(origin.correspondingId!, origin.correspondingName || origin.correspondingId!, b.detail, b.loc, payload, {
        via: 'original',
        component: { id: origin.mainId!, name: origin.mainName || origin.mainId! },
        instanceIds: [],
      });
      // A directly scanned main-component node becomes 'original' once instances depend on it.
      op.via = 'original';
      if (!op.component) op.component = { id: origin.mainId!, name: origin.mainName || origin.mainId! };
      if (!op.instanceIds) op.instanceIds = [];
      if (op.instanceIds.indexOf(origin.instanceId) < 0) op.instanceIds.push(origin.instanceId);
      op.followUps.push(followUp);
      return;
    }

    const why = overrideWhy(levels);
    if (!input.includeOverrides) {
      skipped.push({
        nodeId: node.id, nodeName: node.name, detail: b.detail, reason: 'insideInstance',
        note: `오버라이드 그룹 제외됨 — ${why}`,
      });
      return;
    }
    if (payload.kind === 'mode') payload.keepExisting = keptMode(node.explicitModes, payload.target);
    addOp(node.id, node.name, b.detail, b.loc, payload, { via: 'override', why });
  }

  const opList = Array.from(ops.values());

  const varStats: Record<string, VarStat> = {};
  for (const [id, s] of varNodes) {
    varStats[id] = { nodes: s.nodes.size, bindings: s.bindings, insideInstanceNodes: s.instanceNodes.size };
  }
  const modeStats: Record<string, number> = {};
  for (const [id, s] of modeNodes) modeStats[id] = s.size;

  const groups = new Map<string, OriginalGroup & { instanceSet: Set<string> }>();
  for (const op of opList) {
    if (op.via !== 'original' || !op.component) continue;
    let g = groups.get(op.component.id);
    if (!g) {
      g = { componentId: op.component.id, componentName: op.component.name, bindings: 0, instances: 0, instanceSet: new Set() };
      groups.set(op.component.id, g);
    }
    g.bindings++;
    for (const id of op.instanceIds || []) g.instanceSet.add(id);
  }
  const originalGroups = Array.from(groups.values()).map(({ instanceSet, ...g }) => ({ ...g, instances: instanceSet.size }));
  const overrideOps = opList.filter((o) => o.via === 'override');

  const count = (r: SkipReason) => skipped.filter((s) => s.reason === r).length;
  return {
    ops: opList,
    skipped,
    varStats,
    modeStats,
    originalGroups,
    overrides: overrideOps.map((o) => ({ nodeId: o.nodeId, nodeName: o.nodeName, detail: o.detail, why: o.why || '' })),
    summary: {
      bindings: opList.length,
      nodes: new Set(opList.map((o) => o.nodeId)).size,
      unmatched: count('unmatched'),
      insideInstance: count('insideInstance'),
      keptModes: opList.filter((o) => o.kind === 'mode' && o.keepExisting).length,
      otherSkipped: count('style') + count('indirect') + count('unsupported'),
      originalComponents: originalGroups.length,
      originalBindings: opList.filter((o) => o.via === 'original').length,
      overrideBindings: overrideOps.length,
      overrideNodes: new Set(overrideOps.map((o) => o.nodeId)).size,
    },
  };
}
