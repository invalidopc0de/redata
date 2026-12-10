import { beforeEach, describe, expect, it } from 'vitest';
import {
  collidesWithPreset,
  deleteView,
  hidePreset,
  loadHiddenPresets,
  loadSavedViews,
  paramsMatchView,
  PRESET_VIEWS,
  saveView,
  viewParams,
  type SavedView,
} from './savedViews';

// This jsdom build ships no localStorage; install an in-memory stand-in so
// the persistence path is exercised (the module itself tolerates a missing
// localStorage — that fallback is covered by the corrupt-payload test).
function installLocalStorageStub(): Storage {
  let store: Record<string, string> = {};
  const stub = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
    key: (index: number) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  } as Storage;
  Object.defineProperty(window, 'localStorage', {
    value: stub,
    configurable: true,
    writable: true,
  });
  return stub;
}

beforeEach(() => {
  installLocalStorageStub().clear();
});

describe('saved views persistence', () => {
  it('starts empty (presets are code-defined, not stored)', () => {
    expect(loadSavedViews()).toEqual([]);
  });

  it('saves and reloads a view', () => {
    saveView('my view', new URLSearchParams('q=HITL&range=30d'));
    const views = loadSavedViews();
    expect(views).toHaveLength(1);
    expect(views[0].name).toBe('my view');
    expect(views[0].params).toBe('q=HITL&range=30d');
  });

  it('never stores the view param itself', () => {
    saveView('x', new URLSearchParams('q=HITL&view=x'));
    expect(loadSavedViews()[0].params).toBe('q=HITL');
  });

  it('overwrites a same-named view and keeps the list sorted', () => {
    saveView('b', new URLSearchParams('q=1'));
    saveView('a', new URLSearchParams('q=2'));
    saveView('b', new URLSearchParams('q=3'));
    const views = loadSavedViews();
    expect(views.map((v) => v.name)).toEqual(['a', 'b']);
    expect(views[1].params).toBe('q=3');
  });

  it('deletes a view', () => {
    saveView('keep', new URLSearchParams('q=1'));
    saveView('drop', new URLSearchParams('q=2'));
    deleteView('drop');
    expect(loadSavedViews().map((v) => v.name)).toEqual(['keep']);
  });

  it('ignores a blank name', () => {
    saveView('   ', new URLSearchParams('q=1'));
    expect(loadSavedViews()).toEqual([]);
  });

  it('a corrupt payload degrades to empty, never throws', () => {
    window.localStorage.setItem('redata.savedViews.v1', '{not json');
    expect(loadSavedViews()).toEqual([]);
    window.localStorage.setItem('redata.savedViews.v1', '[1,2,3]');
    expect(loadSavedViews()).toEqual([]);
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

describe('hidden presets', () => {
  it('starts empty (nothing hidden by default)', () => {
    expect(loadHiddenPresets()).toEqual([]);
  });

  it('hides a preset and reloads the hidden list', () => {
    hidePreset('HITL — this month');
    expect(loadHiddenPresets()).toEqual(['HITL — this month']);
  });

  it('hiding the same preset twice keeps one entry', () => {
    hidePreset('a');
    hidePreset('a');
    expect(loadHiddenPresets()).toEqual(['a']);
  });

  it('a corrupt payload degrades to empty, never throws', () => {
    window.localStorage.setItem('redata.hiddenPresets.v1', '{not json');
    expect(loadHiddenPresets()).toEqual([]);
    window.localStorage.setItem('redata.hiddenPresets.v1', '[1,2]');
    expect(loadHiddenPresets()).toEqual([]);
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
