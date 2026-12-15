import { describe, expect, it } from 'vitest';
import { EditorView } from '@codemirror/view';
import { capture, inspectSyntax } from '../src/editor/context';
import { selectionFixture } from './support/selection';

describe('selection diagnosis and precedence', () => {
  it.each(['loadError', 'schemaError', 'conflict'] as const)('reports unavailable preferences: %s', async status => {
    const fixture = await selectionFixture(); fixture.store.status = status;
    expect(fixture.capture()).toEqual({ kind: 'blocked', reason: { kind: 'preferences', status } });
    expect(fixture.dispatches).toBe(0);
  });
  it('continues with active in-memory preferences after a failed save', async () => {
    const fixture = await selectionFixture(); fixture.store.status = 'saveError';
    expect(fixture.capture().kind).toBe('ready');
  });
  it('distinguishes a missing editor, reading view and a disabled editing mode', async () => {
    const fixture = await selectionFixture();
    expect(capture(fixture.view, { workspace: { getLeavesOfType: () => [] } } as unknown as typeof fixture.app, fixture.store))
      .toMatchObject({ kind: 'blocked', reason: { kind: 'noEditor' } });
    expect((await selectionFixture('word', { mode: 'preview' })).capture()).toMatchObject({ reason: { kind: 'noEditor' } });
    await fixture.store.set('livePreview', false);
    expect(fixture.capture()).toMatchObject({ reason: { kind: 'modeDisabled', mode: 'livePreview' } });
    const source = await selectionFixture('word', { live: false }); await source.store.set('sourceMode', false);
    expect(source.capture()).toMatchObject({ reason: { kind: 'modeDisabled', mode: 'source' } });
  });
  it('prioritizes read-only state over composition and cross-line content', async () => {
    const fixture = await selectionFixture('one\ntwo', { readOnly: true, composing: true });
    expect(fixture.capture()).toMatchObject({ reason: { kind: 'readOnly' } });
    expect((await selectionFixture('word', { editable: EditorView.editable.of(false) })).capture()).toMatchObject({ reason: { kind: 'readOnly' } });
  });
  it('rejects composition and multiple selections before an empty main selection', async () => {
    expect((await selectionFixture('word', { composing: true })).capture()).toMatchObject({ reason: { kind: 'composing' } });
    expect((await selectionFixture('word', { multiple: true })).capture()).toMatchObject({ reason: { kind: 'multipleSelections' } });
  });
  it.each([{ text: 'word', from: 1, to: 1 }, { text: ' \t ', from: 0, to: 3 }])('rejects empty or whitespace selections: $text', async ({ text, from, to }) => {
    expect((await selectionFixture(text, { from, to })).capture()).toMatchObject({ reason: { kind: 'emptySelection' } });
  });
  it('prioritizes selection length over real newlines and checks the entire input line', async () => {
    expect((await selectionFixture('a'.repeat(10_000) + '\nb')).capture()).toMatchObject({ reason: { kind: 'tooLong', stage: 'selection' } });
    expect((await selectionFixture('a'.repeat(10_001), { from: 2, to: 3 })).capture()).toMatchObject({ reason: { kind: 'tooLong', stage: 'line' } });
    expect((await selectionFixture('one\ntwo')).capture().kind).toBe('ready');
  });
  it('separates pending parsing, known protected syntax, structural prefixes and unsupported fragments', async () => {
    const pending = await selectionFixture('word', { pending: true });
    expect(inspectSyntax(pending.view.state, 0, 4)).toBe('pending');
    expect(pending.capture()).toMatchObject({ reason: { kind: 'syntaxPending' } });
    for (const [text, from, to] of [['```\nword\n```', 4, 8], ['# title', 0, 7], ['- item', 0, 6]] as const) {
      expect((await selectionFixture(text, { from, to })).capture()).toMatchObject({ reason: { kind: 'protectedSyntax' } });
    }
    for (const [text, from, to] of [['**word**', 2, 4], ['a **word**', 0, 10], ['😀', 0, 1]] as const) {
      expect((await selectionFixture(text, { from, to })).capture()).toMatchObject({ reason: { kind: 'unsupportedFragment' } });
    }
  });
  it.each([['# title', 2, 7], ['- [ ] item', 6, 10], ['> quote', 2, 7], ['中文 😀', 0, 5]] as const)('captures valid text including full input-line length: %s', async (text, from, to) => {
      const fixture = await selectionFixture(text, { from, to, reverse: true });
      const result = fixture.capture(); expect(result.kind).toBe('ready');
      if (result.kind !== 'ready') throw Error('No snapshot');
      expect(result.snapshot.lines[0]!.lineLength).toBe(text.length); expect(result.snapshot.anchor).toBe(to);
      expect(result.snapshot.head).toBe(from); expect(fixture.dispatches).toBe(0);
    });
});

describe('multi-line selection capture', () => {
  it('accepts ordinary paragraphs and blank lines', async () => {
    const fixture = await selectionFixture('甲\n\n乙');
    const result = fixture.capture();
    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') throw Error('No snapshot');
    expect(result.snapshot.lines.map(line => line.source)).toEqual(['甲', '乙']);
  });
  it('excludes a line when the selection ends at that line start', async () => {
    const fixture = await selectionFixture('甲\n乙', { from: 0, to: 2 });
    const result = fixture.capture();
    if (result.kind !== 'ready') throw Error('No snapshot');
    expect(result.snapshot.lines).toHaveLength(1);
    expect(result.snapshot.lines[0]!.source).toBe('甲');
  });
  it.each([
    ['- item\nsecond', 'multiLineStructure'],
    ['# title\nbody', 'multiLineStructure'],
    ['<span style="color:#e05252">x</span>\ny', 'multiLineUnsafe'],
    ['`x`\ny', 'multiLineUnsafe'],
    ['[label](target)\ny', 'unsupportedFragment'],
  ] as const)('rejects unsupported multi-line content: %s', async (text, kind) => {
    expect((await selectionFixture(text)).capture()).toMatchObject({ kind: 'blocked', reason: { kind } });
  });
  it('rejects a multi-line selection whose selected source exceeds MAX_SOURCE', async () => {
    const text = Array.from({ length: 100 }, () => 'a'.repeat(100)).join('\n');
    expect((await selectionFixture(text)).capture()).toMatchObject({ kind: 'blocked', reason: { kind: 'tooLong', stage: 'selection' } });
  });
  it('rejects a boundary that would expand beyond the selected text', async () => {
    const fixture = await selectionFixture('**a**\nb', { from: 2, to: 7 });
    expect(fixture.capture()).toMatchObject({ kind: 'blocked', reason: { kind: 'unsupportedFragment' } });
  });
  it('accepts up to 100 logical lines and rejects more than 100', async () => {
    const hundred = Array.from({ length: 100 }, () => 'x').join('\n');
    expect((await selectionFixture(hundred)).capture().kind).toBe('ready');
    const hundredOne = Array.from({ length: 101 }, () => 'x').join('\n');
    expect((await selectionFixture(hundredOne)).capture()).toMatchObject({ kind: 'blocked', reason: { kind: 'tooManyLines' } });
  });
});

describe('block IDs', () => {
  it.each([
    ['正文 ^anchor', 3, 4], ['正文 ^anchor', 4, 10], ['正文 ^anchor', 0, 10],
    ['正文 ^anchor', 7, 8], ['^anchor', 2, 4], ['- 项目 ^list-1', 6, 12],
    ['甲\n\n^anchor', 0, 5], ['甲\t^A-2\n乙', 2, 8],
  ] as const)('protects %s [%i,%i)', async (text, from, to) => {
    for (const reverse of [true, false]) {
      const fixture = await selectionFixture(text, { from, to, reverse });
      expect(fixture.capture()).toEqual({ kind: 'blocked', reason: { kind: 'protectedSyntax' } });
      expect(fixture.dispatches).toBe(0);
    }
  });
  it.each(['a^2', 'text \\^escaped', 'text ^middle word'])('keeps ordinary carets editable: %s', async text => {
    expect((await selectionFixture(text)).capture().kind).toBe('ready');
  });
});
