import type { NodeRef, RawRef } from './types';

/** Group labels, indexed by rankGroup(). Sent to the UI so it can draw section headers. */
export const RANK_GROUP_LABELS = [
  '페이지 모드 지정',
  '모드 지정',
  '숨김',
  '숨김(인스턴스 내부)',
  '보임',
  '보임(인스턴스 내부)',
  '간접 참조만 — 노드가 쓰는 변수의 값이 이 컬렉션을 alias로 가리킴 (노드에서 교체 불가)',
];

/** Nodes that reach the collection only through another variable's alias; not counted as holding it. */
export const INDIRECT_GROUP = 6;

type Rankable = Pick<NodeRef, 'type' | 'kinds' | 'hidden' | 'insideInstance'>;

/**
 * Which "why is this collection still held" bucket a node falls into; lower = shown first.
 * Fixable-in-place cases come before ones that must be fixed in the main component.
 */
export function rankGroup(n: Rankable): number {
  if (isIndirectOnly(n)) return INDIRECT_GROUP;
  const explicitMode = n.kinds.indexOf('explicit mode') >= 0;
  if (n.type === 'PAGE' && explicitMode) return 0;
  if (explicitMode) return 1;
  if (n.hidden && !n.insideInstance) return 2;
  if (n.hidden) return 3;
  if (!n.insideInstance) return 4;
  return 5;
}

/** True when the node only reaches the collection through another variable's alias. */
function isIndirectOnly(n: Rankable): boolean {
  return n.kinds.every((k) => k === 'indirect alias');
}

/**
 * Order of nodes inside one collection in the result tree.
 * Ties fall through to 0 so traversal order (page order → layers panel order) is kept.
 */
export function compareNodeRefs(a: NodeRef, b: NodeRef): number {
  return rankGroup(a) - rankGroup(b);
}

/** Nodes that really hold `collectionId` (indirect-only ones excluded), for counts after a swap / re-scan. */
export function countDirectNodes(refs: RawRef[], collectionId: string): number {
  return new Set(refs.filter((r) => r.collectionId === collectionId && r.kind !== 'indirect alias').map((r) => r.nodeId)).size;
}
