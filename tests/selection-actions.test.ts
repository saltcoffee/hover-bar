import { describe, expect, it } from 'vitest';
import { undo } from '@codemirror/commands';
import { applyEdit } from '../src/editor/apply-edit';
import { formatSelection, linkSelection } from '../src/editor/selection-actions';
import { DEFAULTS } from '../src/settings/model';
import { toolbarModel } from '../src/editor/toolbar-model';
import { linkPlan } from '../src/links/wikilink';
import { locateFragment } from '../src/formatting/fragment';
import { decodeText } from '../src/formatting/text';
import { formatFragment } from '../src/formatting/markdown';
import { selectionFixture } from './support/selection';

describe('whole-line budget shared by display and commit', () => {
  it.each([9997, 9999])('rejects an over-budget result before writing from a %s-unit line', async length => {
    const fixture = await selectionFixture('a'.repeat(length), { from: 1, to: 2 });
    const captured = fixture.capture(); if (captured.kind !== 'ready') throw Error('No snapshot');
    const snapshot = captured.snapshot;
    expect(formatSelection(snapshot, 'bold')).toEqual({ kind: 'unavailable', reason: 'tooLong' });
    expect(toolbarModel(snapshot, DEFAULTS, key => key).controls.bold).toMatchObject({ enabled: false, reason: 'tooLong' });
    const unguarded = formatFragment(snapshot.lines[0]!.located, snapshot.lines[0]!.source, 'bold');
    if (unguarded.kind !== 'edit') throw Error('Expected a fragment plan');
    expect(applyEdit(fixture.view, snapshot, unguarded.plan)).toBe(false);
    expect(fixture.dispatches).toBe(0); expect(undo(fixture.view)).toBe(false);
  });
  it('allows exactly 10,000 units, recaptures and can shorten the formatted line', async () => {
    const fixture = await selectionFixture('a'.repeat(9996), { from: 1, to: 2, reverse: true });
    const before = fixture.capture(); if (before.kind !== 'ready') throw Error('No snapshot');
    const add = formatSelection(before.snapshot, 'bold'); if (add.kind !== 'edit') throw Error('No plan');
    expect(applyEdit(fixture.view, before.snapshot, add.plan)).toBe(true); expect(fixture.view.state.doc.length).toBe(10_000);
    const after = fixture.capture(); if (after.kind !== 'ready') throw Error('Cannot continue');
    expect(after.snapshot.anchor).toBeGreaterThan(after.snapshot.head);
    const remove = formatSelection(after.snapshot, 'bold'); if (remove.kind !== 'edit') throw Error('No inverse');
    expect(applyEdit(fixture.view, after.snapshot, remove.plan)).toBe(true); expect(fixture.view.state.doc.length).toBe(9996);
    undo(fixture.view); expect(fixture.view.state.doc.length).toBe(10_000);
  });
  it('counts structural prefixes in the budget and refuses malformed cross-line plans', async () => {
    const fixture = await selectionFixture('# ' + 'a'.repeat(9994), { from: 3, to: 4 });
    const captured = fixture.capture(); if (captured.kind !== 'ready') throw Error('No snapshot');
    const result = formatSelection(captured.snapshot, 'bold'); if (result.kind !== 'edit') throw Error('No plan');
    const malformed = { changes: [{ ...result.plan.changes[0]!, insert: 'a\nb' }], selection: result.plan.selection };
    expect(applyEdit(fixture.view, captured.snapshot, malformed)).toBe(false);
    expect(applyEdit(fixture.view, captured.snapshot, result.plan)).toBe(true); expect(fixture.view.state.doc.length).toBe(10_000);
  });
  it('protects the final transaction from composition or a changed selection count', async () => {
    const fixture = await selectionFixture(); const captured = fixture.capture(); if (captured.kind !== 'ready') throw Error('No snapshot');
    const result = formatSelection(captured.snapshot, 'bold'); if (result.kind !== 'edit') throw Error('No plan');
    Object.defineProperty(fixture.view, 'composing', { value: true });
    expect(applyEdit(fixture.view, captured.snapshot, result.plan)).toBe(false); expect(fixture.dispatches).toBe(0);
  });
  it.each([
    { name: 'resulting line', source: 'a'.repeat(9999), from: 1, to: 2 },
    { name: 'fragment output', source: 'a'.repeat(9997), from: 0, to: 9997 },
    { name: 'structural prefix', source: '# ' + 'a'.repeat(9995), from: 2, to: 3 },
  ])('disables an over-budget quick link before activation: $name', async ({ source, from, to }) => {
    const fixture = await selectionFixture(source, { from, to });
    const captured = fixture.capture(); if (captured.kind !== 'ready') throw Error('No snapshot');
    const snapshot = captured.snapshot, model = toolbarModel(snapshot, DEFAULTS, key => key);
    expect(model.controls.link).toEqual({ enabled: false, reason: 'tooLong' });
    expect(linkSelection(snapshot, snapshot.lines[0]!.located.fragment.text)).toEqual({ kind: 'unavailable', reason: 'tooLong' });
    // A note-picker target is still unknown; each actual candidate is checked separately.
    expect(model.controls.chooseNote).toEqual({ enabled: true });
    expect(fixture.dispatches).toBe(0); expect(undo(fixture.view)).toBe(false);
  });
  it.each([false, true])('allows a quick link at exactly 10,000 units (wholeSelection=%s)', async wholeSelection => {
    const source = 'a'.repeat(9996);
    const fixture = await selectionFixture(source, { from: wholeSelection ? 0 : 1, to: wholeSelection ? source.length : 2 });
    const captured = fixture.capture(); if (captured.kind !== 'ready') throw Error('No snapshot');
    const snapshot = captured.snapshot;
    expect(toolbarModel(snapshot, DEFAULTS, key => key).controls.link).toEqual({ enabled: true });
    const result = linkSelection(snapshot, snapshot.lines[0]!.located.fragment.text); if (result.kind !== 'edit') throw Error('No link plan');
    expect(applyEdit(fixture.view, snapshot, result.plan)).toBe(true); expect(fixture.view.state.doc.length).toBe(10_000);
    expect(undo(fixture.view)).toBe(true); expect(fixture.view.state.doc.toString()).toBe(source);
  });
});

describe('link and action rejection reasons', () => {
  it.each([['`word`', 'codeOnly'], ['**word**', 'plainOnly'], ['bad|name', 'invalidText']] as const)('reports the actual source restriction: %s', (source, reason) => {
      const located = locateFragment(source, 0, source.length)!;
      expect(linkPlan(located, source, 'target')).toEqual({ kind: 'unavailable', reason });
    });
  it('distinguishes invalid targets, fragment output and resulting-line limits', async () => {
    const fixture = await selectionFixture('a'.repeat(9997)); const result = fixture.capture(); if (result.kind !== 'ready') throw Error('No snapshot');
    expect(linkSelection(result.snapshot, 'bad#target')).toEqual({ kind: 'unavailable', reason: 'invalidTarget' });
    expect(linkSelection(result.snapshot, result.snapshot.lines[0]!.located.fragment.text)).toEqual({ kind: 'unavailable', reason: 'tooLong' });
    const short = await selectionFixture('a'.repeat(9999), { from: 1, to: 2 }); const selected = short.capture(); if (selected.kind !== 'ready') throw Error('No snapshot');
    expect(linkSelection(selected.snapshot, 'note')).toEqual({ kind: 'unavailable', reason: 'tooLong' });
  });
  it('does not label code conflicts as length failures or invalid links', async () => {
    const fixture = await selectionFixture('`word`'); const result = fixture.capture(); if (result.kind !== 'ready') throw Error('No snapshot');
    const model = toolbarModel(result.snapshot, DEFAULTS, key => key);
    expect(model.controls.bold).toMatchObject({ enabled: false, reason: 'codeOnly' });
    expect(model.controls.link).toMatchObject({ enabled: false, reason: 'codeOnly' });
    expect(model.controls.code).toMatchObject({ enabled: true, pressed: true });
    expect(model.resets.foreground).toMatchObject({ enabled: false, reason: 'codeOnly' });
  });
});

describe('safe format toggles', () => {
  it.each([2, 3])('keeps the separator and block ID at selection end %i', async to => {
    const fixture = await selectionFixture('正文 ^anchor', { to });
    for (const expected of ['**正文** ^anchor', '正文 ^anchor']) {
      const capture = fixture.capture();
      if (capture.kind !== 'ready') throw Error('Cannot capture');
      const result = formatSelection(capture.snapshot, 'bold');
      if (result.kind !== 'edit') throw Error('No plan');
      expect(applyEdit(fixture.view, capture.snapshot, result.plan)).toBe(true);
      expect(fixture.view.state.doc.toString()).toBe(expected);
    }
  });

  it.each(['bold', 'italic', 'strike', 'highlight'] as const)('recaptures and removes %s without rewriting the body', async mark => {
    for (const [text, body] of [
      ['甲（重点）乙', '（重点）'], ['foo(bar)baz', '(bar)'], ['Hello, world!', 'Hello, world!'],
      ['你好，世界！', '你好，世界！'], ['foo &amp; bar\\!', 'foo &amp; bar\\!'], ['a^2', 'a^2'],
    ] as const) {
      const from = text.indexOf(body);
      const fixture = await selectionFixture(text, { from, to: from + body.length, reverse: true });
      for (const pressed of [false, true]) {
        const capture = fixture.capture();
        if (capture.kind !== 'ready') throw Error('Cannot capture ' + fixture.view.state.doc.toString());
        expect(toolbarModel(capture.snapshot, DEFAULTS, key => key).controls[mark]).toMatchObject({ enabled: true, pressed });
        const result = formatSelection(capture.snapshot, mark);
        if (result.kind !== 'edit') throw Error('No plan for ' + text);
        expect(applyEdit(fixture.view, capture.snapshot, result.plan)).toBe(true);
        const { state } = fixture.view, selection = state.selection.main;
        expect(selection.anchor).toBeGreaterThan(selection.head);
        expect(state.sliceDoc(selection.from, selection.to)).toBe(body);
      }
      expect(fixture.view.state.doc.toString()).toBe(text);
      expect(fixture.dispatches).toBe(2);
      expect(undo(fixture.view)).toBe(true);
      expect(fixture.view.state.doc.toString()).not.toBe(text);
      expect(undo(fixture.view)).toBe(true);
      expect(fixture.view.state.doc.toString()).toBe(text);
    }
  });

  it.each([9996, 9997])('uses the actual multi-line result for a line of length %i', async length => {
    const fixture = await selectionFixture('a'.repeat(length) + '\n乙', { from: length - 2 });
    const capture = fixture.capture();
    if (capture.kind !== 'ready') throw Error('Cannot capture');
    const enabled = length === 9996;
    expect(toolbarModel(capture.snapshot, DEFAULTS, key => key).controls.bold.enabled).toBe(enabled);
    expect(formatSelection(capture.snapshot, 'bold').kind).toBe(enabled ? 'edit' : 'unavailable');
    expect(fixture.dispatches).toBe(0);
  });

  it.each([['甲\n\n乙', 3], ['\n甲\n\n乙', 4], ['\n甲', 2], ['甲\n  \n乙', 5]] as const)('preserves blank lines in %s', async (text, to) => {
    for (const reverse of [false, true]) {
      const fixture = await selectionFixture(text, { to, reverse });
      for (const delta of [4, 0]) {
        const capture = fixture.capture();
        if (capture.kind !== 'ready') throw Error('Cannot capture');
        const { snapshot } = capture;
        expect(snapshot.lines).toHaveLength(1);
        const controls = toolbarModel(snapshot, DEFAULTS, key => key).controls;
        for (const action of ['foreground', 'background', 'code', 'clearColors', 'link', 'chooseNote'] as const) {
          expect(controls[action]).toMatchObject({ enabled: false, reason: 'multiLineDisabled' });
        }
        expect(formatSelection(snapshot, 'code')).toMatchObject({ reason: 'multiLineDisabled' });
        expect(linkSelection(snapshot, 'note')).toMatchObject({ reason: 'multiLineDisabled' });
        const result = formatSelection(snapshot, 'bold');
        if (result.kind !== 'edit') throw Error('No plan');
        expect(applyEdit(fixture.view, snapshot, result.plan)).toBe(true);
        expect(fixture.view.state.doc.toString()).toBe(delta ? text.replace('甲', '**甲**') : text);
        const { anchor, head } = fixture.view.state.selection.main;
        expect([anchor, head]).toEqual(reverse ? [to + delta, 0] : [0, to + delta]);
      }
    }
  });
});

describe('preflight refusals', () => {
  it.each([
    ['foo!bar', 3, 4, 'unsafeFormat'],
    ['first\n!bar', 0, 7, 'unsafeFormat'],
    ['**^anchor**', 2, 9, 'protectedSyntax'],
    ['**1**. item', 2, 3, 'protectedSyntax'],
  ] as const)('checks the complete candidate before enabling bold for %s', async (text, from, to, reason) => {
    const fixture = await selectionFixture(text, { from, to });
    const capture = fixture.capture();
    if (capture.kind !== 'ready') throw Error('Cannot capture');
    expect(formatSelection(capture.snapshot, 'bold')).toEqual({ kind: 'unavailable', reason });
    expect(toolbarModel(capture.snapshot, DEFAULTS, key => key).controls.bold).toMatchObject({ enabled: false, reason });
    expect(fixture.dispatches).toBe(0);
    expect(undo(fixture.view)).toBe(false);
  });

  it('rejects a multi-line range that would be too large to recapture after editing', async () => {
    const fixture = await selectionFixture('a'.repeat(4999) + '\n' + 'b'.repeat(4999));
    const capture = fixture.capture();
    if (capture.kind !== 'ready') throw Error('Cannot capture');
    expect(formatSelection(capture.snapshot, 'bold')).toEqual({ kind: 'unavailable', reason: 'tooLong' });
    expect(toolbarModel(capture.snapshot, DEFAULTS, key => key).controls.bold.enabled).toBe(false);
    expect(fixture.dispatches).toBe(0);
  });

  it('rejects a change that would consume the separator before a block ID', async () => {
    const fixture = await selectionFixture('正文 ^anchor', { to: 3 });
    const capture = fixture.capture();
    if (capture.kind !== 'ready') throw Error('Cannot capture');
    const result = formatSelection(capture.snapshot, 'bold');
    if (result.kind !== 'edit') throw Error('No plan');
    const change = { ...result.plan.changes[0]!, insert: '**正文**' };
    expect(applyEdit(fixture.view, capture.snapshot, { ...result.plan, changes: [change] })).toBe(false);
    expect(fixture.dispatches).toBe(0);
  });
});

describe('color and emphasis in the same selection', () => {
  it.each(['foreground', 'background'] as const)('can toggle %s and bold in either order', async kind => {
    for (const [src, body] of [['甲（重点）乙', '（重点）'], ['foo(bar)baz', '(bar)']] as const) {
      const from = src.indexOf(body);
      const fixture = await selectionFixture(src, { from, to: from + body.length });
      for (const action of ['bold', kind, 'bold', 'bold', 'clearColors', 'bold'] as const) {
        const capture = fixture.capture();
        if (capture.kind !== 'ready') throw Error('Cannot capture ' + fixture.view.state.doc.toString());
        const result = formatSelection(capture.snapshot, action, action === kind ? '#ee1234' : undefined);
        if (result.kind !== 'edit') throw Error('No plan for ' + action);
        expect(applyEdit(fixture.view, capture.snapshot, result.plan)).toBe(true);
        const { state } = fixture.view;
        expect(decodeText(state.sliceDoc(state.selection.main.from, state.selection.main.to))).toBe(body);
      }
      // Removing an HTML color retains the existing Markdown escape policy.
      expect(decodeText(fixture.view.state.doc.toString())).toBe(src);
    }
  });
});
