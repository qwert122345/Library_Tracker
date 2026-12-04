// Re-checks the nodes of one collection without traversing the whole scope again.

import { countDirectNodes } from './ranking';
import { Resolver } from './resolver';
import type { ScanOutput } from './scanner';
import { scanNodes } from './scanner';
import type { LibraryGroup, RawRef } from './types';

export interface RescanOutcome {
  out: ScanOutput;
  resolver: Resolver;
  libraries: LibraryGroup[];
  /** Nodes really holding the collection (indirect-only excluded) before / after. */
  before: number;
  after: number;
}

/**
 * Replaces the raw refs of every node currently listed under `collectionId` with freshly read ones,
 * then re-resolves the whole result so other collections those nodes touch stay consistent.
 */
export async function rescanCollection(
  out: ScanOutput,
  resolvedRefs: RawRef[],
  collectionId: string,
): Promise<RescanOutcome> {
  const ids = Array.from(new Set(resolvedRefs.filter((r) => r.collectionId === collectionId).map((r) => r.nodeId)));
  const fresh = await scanNodes(ids);
  const idSet = new Set(ids);

  const nodes = new Map(out.nodes);
  for (const id of ids) nodes.delete(id);
  for (const [id, info] of fresh.nodes) nodes.set(id, info);

  const merged: ScanOutput = {
    ...out,
    refs: out.refs.filter((r) => !idSet.has(r.nodeId)).concat(fresh.refs),
    nodes,
    warnings: [...out.warnings, ...fresh.warnings],
  };

  const resolver = new Resolver();
  const libraries = await resolver.resolve(merged, () => {});
  const before = countDirectNodes(resolvedRefs, collectionId);
  return { out: merged, resolver, libraries, before, after: countDirectNodes(resolver.refs, collectionId) };
}
