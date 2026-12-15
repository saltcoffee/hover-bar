import { isCanonicalHex } from './colors';
import { locateFragment } from './fragment';
import { htmlText, markdownText } from './text';
import { MAX_SOURCE, type EditChange, type FormatAction, type FormatResult, type Fragment, type LocatedFragment, type PlanSelection } from './types';

function serialize(fragment: Fragment): { source: string; contentFrom: number; contentTo: number } {
  let prefix = fragment.leading;
  let suffix = fragment.trailing;
  const add = (open: string, close = open) => { prefix += open; suffix = close + suffix; };
  for (const [mark, token] of [['strike', '~~'], ['highlight', '=='], ['italic', '*'], ['bold', '**']] as const) {
    if (fragment.marks.includes(mark)) add(token);
  }
  let text: string;
  if (fragment.code) {
    const longest = Math.max(0, ...[...fragment.text.matchAll(/`+/g)].map(match => match[0].length));
    const token = '`'.repeat(longest + 1);
    const padded = fragment.text.startsWith('`') || fragment.text.endsWith('`') || (fragment.text.startsWith(' ') && fragment.text.endsWith(' '));
    add(token + (padded ? ' ' : ''), (padded ? ' ' : '') + token);
    text = fragment.text;
  } else if (fragment.foreground || fragment.background) {
    const style = [fragment.foreground && `color:${fragment.foreground}`, fragment.background && `background-color:${fragment.background}`].filter(Boolean).join(';');
    add(`<span style="${style}">`, '</span>');
    text = htmlText(fragment.text);
  } else text = fragment.plainSource ?? markdownText(fragment.text);
  return { source: prefix + text + suffix, contentFrom: prefix.length, contentTo: prefix.length + text.length };
}

function selectionFor(base: number, change: EditChange): PlanSelection {
  return { anchor: base + change.from + change.contentFrom, head: base + change.from + change.contentTo };
}

function canRecapture(source: string, located: LocatedFragment, next: Fragment, serialized: ReturnType<typeof serialize>): boolean {
  const { from, to } = located;
  // Whole lines of ordinary words have no competing inline delimiters. Avoid
  // parsing each such line four more times on every toolbar refresh.
  if (from === 0 && to === source.length && next.plainSource && /^[\p{L}\p{N}\p{M} ,.!?，。！？、；：（）]+$/u.test(next.plainSource)) return true;
  if (serialized.source[serialized.contentTo - 1] === '=' && serialized.source.startsWith('==', serialized.contentTo)) return false;
  const line = source.slice(0, from) + serialized.source + source.slice(to);
  const found = locateFragment(line, from + serialized.contentFrom, from + serialized.contentTo);
  if (!found || found.from !== from + next.leading.length || found.to !== from + serialized.source.length - next.trailing.length) return false;
  const actual = found.fragment;
  return !actual.code && actual.text === next.text && actual.foreground === next.foreground && actual.background === next.background &&
    actual.marks.length === next.marks.length && next.marks.every(mark => actual.marks.includes(mark));
}

function planFor(located: LocatedFragment, source: string, next: Fragment, base: number, line: number): FormatResult {
  let serialized = serialize(next);
  // Oversized lines are rejected by the shared editor budget, including any structural prefix.
  if ((located.fragment.marks.length || next.marks.length) && source.length - (located.to - located.from) + serialized.source.length <= MAX_SOURCE &&
    !canRecapture(source, located, next, serialized)) {
    if (!next.plainSource) return { kind: 'unavailable', reason: 'unsafeFormat' };
    // Keep existing escapes and entities. Obsidian can close a highlight on
    // the last '=' of the body even if that character is backslash-escaped.
    const escaped = next.plainSource.replace(/\\.|[\\*_=~]/g, token => {
      if (next.marks.includes('highlight') && token.endsWith('=')) return '&#61;';
      return token.length === 2 ? token : '\\' + token;
    });
    if (escaped === next.plainSource) return { kind: 'unavailable', reason: 'unsafeFormat' };
    serialized = serialize({ ...next, plainSource: escaped });
    if (source.length - (located.to - located.from) + serialized.source.length > MAX_SOURCE) return { kind: 'unavailable', reason: 'tooLong' };
    if (!canRecapture(source, located, next, serialized)) return { kind: 'unavailable', reason: 'unsafeFormat' };
  }
  if (serialized.source.length > MAX_SOURCE) return { kind: 'unavailable', reason: 'tooLong' };
  const expected = source.slice(located.from, located.to);
  if (serialized.source === expected) return { kind: 'noop' };
  const change: EditChange = { line, from: located.from, to: located.to, expected, insert: serialized.source, contentFrom: serialized.contentFrom, contentTo: serialized.contentTo };
  return { kind: 'edit', plan: { changes: [change], selection: selectionFor(base, change) } };
}

/** Single-fragment path used by colors, inline code, and direct callers. Marks are unified through planFormat. */
export function formatFragment(located: LocatedFragment, source: string, action: FormatAction, color?: string, base = 0, line = 0): FormatResult {
  if (!['bold', 'italic', 'strike', 'highlight', 'code', 'clearColors', 'foreground', 'background'].includes(action)) return { kind: 'unavailable', reason: 'invalidParameter' };
  const original = located.fragment;
  if (original.code && action !== 'code') return { kind: 'unavailable', reason: 'codeOnly' };
  if (action === 'code' && (original.marks.length || original.foreground || original.background)) return { kind: 'unavailable', reason: 'plainOnly' };
  if (action === 'bold' || action === 'italic' || action === 'strike' || action === 'highlight') {
    const marks = original.marks.includes(action) ? original.marks.filter(mark => mark !== action) : [...original.marks, action];
    return planFor(located, source, { ...original, marks }, base, line);
  }
  if (action === 'foreground' || action === 'background') {
    if (color !== undefined && !isCanonicalHex(color)) return { kind: 'unavailable', reason: 'invalidParameter' };
    if (original[action] === color) return { kind: 'noop' };
    return planFor(located, source, { ...original, [action]: color }, base, line);
  }
  if (action === 'clearColors') {
    if (!original.foreground && !original.background) return { kind: 'noop' };
    return planFor(located, source, { ...original, foreground: undefined, background: undefined }, base, line);
  }
  return planFor(located, source, { ...original, code: !original.code, plainSource: original.code ? undefined : original.plainSource }, base, line);
}
