// Mapping instance-child node IDs back to nodes inside main components. Pure.

export interface InstanceLevel {
  /** The instance whose main component this level looks into. */
  instanceId: string;
  /** ID of the node inside that instance's main component that corresponds to the layer. */
  correspondingId: string;
}

/**
 * Instance children have IDs like "I<instance>;<node in main>". Nested instances add a segment per
 * level: "I<outer>;<nested instance in outer main>;<node in nested main>".
 *
 * Returns one entry per level, innermost (the instance directly containing the layer) first.
 * Returns [] for IDs that are not instance children.
 */
export function instanceLevels(nodeId: string): InstanceLevel[] {
  if (!nodeId.startsWith('I')) return [];
  const segs = nodeId.slice(1).split(';');
  if (segs.length < 2 || segs.some((s) => !s)) return [];
  const join = (parts: string[]) => (parts.length === 1 ? parts[0] : `I${parts.join(';')}`);

  const levels: InstanceLevel[] = [];
  for (let j = segs.length - 1; j >= 1; j--) {
    levels.push({ instanceId: join(segs.slice(0, j)), correspondingId: join(segs.slice(j)) });
  }
  return levels;
}
