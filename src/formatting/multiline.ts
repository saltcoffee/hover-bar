import { formatFragment } from './markdown';
import type { EditChange, FormatResult, LineSegment, Mark, PlanSelection } from './types';

/** A multi-line range includes blank lines, even when only one segment is editable. */
export function planFormat(lines: readonly LineSegment[], action: Mark, range: PlanSelection | null): FormatResult {
  if (!lines.length) return { kind: 'noop' };
  if (!range) {
    const first = lines[0]!;
    return formatFragment(first.located, first.source, action, undefined, first.base);
  }
  const allHave = lines.every(line => line.located.fragment.marks.includes(action));
  const changes: EditChange[] = [];
  let delta = 0;
  for (let i = 0; i < lines.length; i++) {
    const segment = lines[i]!;
    if (!allHave && segment.located.fragment.marks.includes(action)) continue;
    const result = formatFragment(segment.located, segment.source, action, undefined, segment.base, i);
    if (result.kind === 'unavailable') return result;
    if (result.kind === 'noop') continue;
    const change = result.plan.changes[0]!;
    changes.push(change);
    delta += change.insert.length - change.expected.length;
  }
  if (!changes.length) return { kind: 'noop' };
  return { kind: 'edit', plan: { changes, selection: { anchor: range.anchor, head: range.head + delta } } };
}
