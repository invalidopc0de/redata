import { describe, expect, it } from 'vitest';
import {
  collidesWithPreset,
  deleteView,
  hidePreset,
  paramsMatchView,
  PRESET_VIEWS,
  saveView,
  viewParams,
  type SavedView,
} from './savedViews';

// The saved-view list updates (run-browser D6): the views and hidden
// presets ride the per-user state bundle (auth design: "Per-user state");
// the helpers are the pure list updates the pane applies optimistically.

describe('saveView', () => {
  it('adds a view with its param set', () => {
    const views = saveView([], 'my view', new URLSearchParams('q=HITL&range=30d'));
    expect(views).toHaveLength(1);
    expect(views[0].name).toBe('my view');
    expect(views[0].params).toBe('q=HITL&range=30d');
  });

  it('never stores the view param itself', () => {
    const views = saveView([], 'x', new URLSearchParams('q=HITL&view=x'));
    expect(views[0].params).toBe('q=HITL');
  });

  it('overwrites a same-named view and keeps the list sorted', () => {
    let views = saveView([], 'b', new URLSearchParams('q=1'));
    views = saveView(views, 'a', new URLSearchParams('q=2'));
    views = saveView(views, 'b', new URLSearchParams('q=3'));
    expect(views.map((v) => v.name)).toEqual(['a', 'b']);
    expect(views[1].params).toBe('q=3');
  });

  it('ignores a blank name', () => {
    const views = saveView([], '   ', new URLSearchParams('q=1'));
    expect(views).toEqual([]);
  });

  it('deletes a view', () => {
    let views = saveView([], 'keep', new URLSearchParams('q=1'));
    views = saveView(views, 'drop', new URLSearchParams('q=2'));
    expect(deleteView(views, 'drop').map((v) => v.name)).toEqual(['keep']);
  });
});

describe('presets', () => {
  it('render alongside user views (code-defined, D6)', () => {
    expect(PRESET_VIEWS.length).toBeGreaterThan(0);
    expect(PRESET_VIEWS.some((v) => v.name.includes('HITL'))).toBe(true);
    expect(PRESET_VIEWS.some((v) => v.name.includes('V42'))).toBe(true);
  });

  it('collidesWithPreset flags a preset name and nothing else (CR-8)', () => {
    for (const preset of PRESET_VIEWS) {
      expect(collidesWithPreset(preset.name)).toBe(true);
    }
    expect(collidesWithPreset('my view')).toBe(false);
    expect(collidesWithPreset('')).toBe(false);
    // Case matters: the chips key on the exact name.
    expect(collidesWithPreset(PRESET_VIEWS[0].name.toLowerCase())).toBe(
      PRESET_VIEWS[0].name === PRESET_VIEWS[0].name.toLowerCase(),
    );
  });
});

describe('hidePreset', () => {
  it('hides a preset by name', () => {
    expect(hidePreset([], 'HITL — this month')).toEqual(['HITL — this month']);
  });

  it('hiding the same preset twice keeps one entry', () => {
    const hidden = hidePreset(hidePreset([], 'a'), 'a');
    expect(hidden).toEqual(['a']);
  });
});

describe('paramsMatchView', () => {
  const view: SavedView = { name: 'v', params: 'q=HITL&range=30d' };

  it('matches an identical param set', () => {
    expect(paramsMatchView(new URLSearchParams('q=HITL&range=30d'), view)).toBe(
      true,
    );
  });

  it('ignores the view param itself', () => {
    expect(
      paramsMatchView(new URLSearchParams('q=HITL&range=30d&view=v'), view),
    ).toBe(true);
  });

  it('differs when a param is added, removed, or changed', () => {
    expect(
      paramsMatchView(new URLSearchParams('q=HITL&range=30d&q2=x'), view),
    ).toBe(false);
    expect(paramsMatchView(new URLSearchParams('q=HITL'), view)).toBe(false);
    expect(
      paramsMatchView(new URLSearchParams('q=HITL&range=7d'), view),
    ).toBe(false);
  });

  it('viewParams parses the stored params back', () => {
    expect([...viewParams(view).entries()].sort()).toEqual([
      ['q', 'HITL'],
      ['range', '30d'],
    ]);
  });
});
