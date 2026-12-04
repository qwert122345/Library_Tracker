// Reading the variable currently bound at a BindingLoc. Shared by the session (is the source
// still bound in the main component?) and the applier (re-check right before / after writing).

import type { BindingLoc } from '../types';

function aliasId(alias: unknown): string | null {
  return alias && typeof alias === 'object' && (alias as VariableAlias).type === 'VARIABLE_ALIAS'
    ? (alias as VariableAlias).id
    : null;
}

function solidColorId(paint: Paint | undefined): string | null {
  return paint && paint.type === 'SOLID' && paint.boundVariables ? aliasId(paint.boundVariables.color) : null;
}

/** Variable ID bound at `loc`, or null when nothing (or something unreadable) is there. */
export function readBoundVariableId(node: BaseNode, loc: BindingLoc): string | null {
  const n = node as any;
  try {
    switch (loc.t) {
      case 'field':
        return aliasId(n.boundVariables && n.boundVariables[loc.field]);
      case 'paint':
        return Array.isArray(n[loc.field]) ? solidColorId(n[loc.field][loc.index]) : null;
      case 'gradientStop': {
        const paint = Array.isArray(n[loc.field]) ? n[loc.field][loc.index] : null;
        const stop = paint && Array.isArray(paint.gradientStops) ? paint.gradientStops[loc.stop] : null;
        return stop && stop.boundVariables ? aliasId(stop.boundVariables.color) : null;
      }
      case 'effect': {
        const e = n.effects && n.effects[loc.index];
        return e && 'boundVariables' in e && e.boundVariables ? aliasId(e.boundVariables[loc.field]) : null;
      }
      case 'grid': {
        const g = n.layoutGrids && n.layoutGrids[loc.index];
        return g && g.boundVariables ? aliasId(g.boundVariables[loc.field]) : null;
      }
      case 'componentProperty': {
        const props = n.boundVariables && n.boundVariables.componentProperties;
        return aliasId(props && props[loc.name]);
      }
      case 'textRange':
        return node.type === 'TEXT' ? aliasId(node.getRangeBoundVariable(loc.start, loc.end, loc.field)) : null;
      case 'textRangeFill': {
        if (node.type !== 'TEXT') return null;
        const fills = node.getRangeFills(loc.start, loc.end);
        return typeof fills === 'symbol' ? null : solidColorId(fills[loc.index]);
      }
      default:
        return null;
    }
  } catch {
    // e.g. a text range that no longer exists on this node
    return null;
  }
}

/** Mode pinned on `node` for `collectionId`, or null. */
export function readExplicitMode(node: BaseNode, collectionId: string): string | null {
  const modes = (node as any).explicitVariableModes as Record<string, string> | undefined;
  return modes && collectionId in modes ? modes[collectionId] : null;
}

export const locKey = (loc: BindingLoc) => JSON.stringify(loc);
