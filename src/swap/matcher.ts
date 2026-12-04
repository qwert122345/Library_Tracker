import type { ModeInfo, ModeMatch, Overrides, SourceVar, TargetVar, VarMatch } from './types';

/**
 * Pairs each source variable with a target library variable.
 * Priority: manual override (incl. explicit skip) → exact name path with the same resolvedType → none.
 */
export function matchVariables(sources: SourceVar[], targets: TargetVar[], overrides: Overrides): VarMatch[] {
  const byKey = new Map(targets.map((t) => [t.key, t]));
  const byName = new Map<string, TargetVar[]>();
  for (const t of targets) {
    const list = byName.get(t.name);
    list ? list.push(t) : byName.set(t.name, [t]);
  }

  return sources.map((source): VarMatch => {
    const sameName = byName.get(source.name) || [];
    const typed = sameName.find((t) => t.resolvedType === source.resolvedType) || null;
    const otherType = typed ? null : sameName.length ? sameName[0].resolvedType : null;

    if (source.id in overrides) {
      const key = overrides[source.id];
      if (key === null) return { source, target: null, how: 'skip', sameNameOtherType: otherType };
      const manual = byKey.get(key);
      // A manual pick of another type would fail at apply time; treat it as unmatched instead.
      if (manual && manual.resolvedType === source.resolvedType) {
        return { source, target: manual, how: 'manual', sameNameOtherType: otherType };
      }
    }
    return typed
      ? { source, target: typed, how: 'auto', sameNameOtherType: null }
      : { source, target: null, how: 'none', sameNameOtherType: otherType };
  });
}

const normalize = (s: string) => s.trim().toLowerCase();

/** Pairs source modes with target modes by name (case/whitespace-insensitive), overrides first. */
export function matchModes(sources: ModeInfo[], targets: ModeInfo[], overrides: Overrides): ModeMatch[] {
  return sources.map((source): ModeMatch => {
    if (source.modeId in overrides) {
      const id = overrides[source.modeId];
      if (id === null) return { source, target: null, how: 'skip' };
      const manual = targets.find((t) => t.modeId === id);
      if (manual) return { source, target: manual, how: 'manual' };
    }
    const auto = targets.find((t) => normalize(t.name) === normalize(source.name)) || null;
    return { source, target: auto, how: auto ? 'auto' : 'none' };
  });
}
