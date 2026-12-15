import { formatFragment } from '../formatting/markdown';
import { planFormat } from '../formatting/multiline';
import type { FormatAction, FormatResult, Mark } from '../formatting/types';
import { linkPlan, type LinkResult } from '../links/wikilink';
import { checkPlanBudget } from './apply-edit';
import type { SelectionSnapshot } from './context';

const MARKS: readonly Mark[] = ['bold', 'italic', 'strike', 'highlight'];
const isMark = (action: FormatAction): action is Mark => (MARKS as readonly string[]).includes(action);

export function formatSelection(snapshot: SelectionSnapshot, action: FormatAction, color?: string): FormatResult {
  if (snapshot.multiLine && !isMark(action)) return { kind: 'unavailable', reason: 'multiLineDisabled' };
  const segment = snapshot.lines[0]!;
  const result = isMark(action)
    ? planFormat(snapshot.lines, action, snapshot.multiLine
      ? { anchor: Math.min(snapshot.anchor, snapshot.head), head: Math.max(snapshot.anchor, snapshot.head) }
      : null)
    : formatFragment(segment.located, segment.source, action, color, segment.base, 0);
  if (result.kind === 'edit') {
    const budget = checkPlanBudget(snapshot, result.plan);
    if (budget.kind === 'unavailable') return budget;
  }
  return result;
}

export function linkSelection(snapshot: SelectionSnapshot, target: string): LinkResult {
  if (snapshot.multiLine) return { kind: 'unavailable', reason: 'multiLineDisabled' };
  const segment = snapshot.lines[0]!;
  const result = linkPlan(segment.located, segment.source, target, segment.base);
  if (result.kind === 'edit') {
    const budget = checkPlanBudget(snapshot, result.plan);
    if (budget.kind === 'unavailable') return budget;
  }
  return result;
}
