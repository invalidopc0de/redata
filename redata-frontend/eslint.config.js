import js from '@eslint/js';
import globals from 'globals';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';

export default tseslint.config(
  { ignores: ['dist', 'src/api/generated'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      // Underscore-prefixed identifiers are intentionally unused (e.g. a
      // mock's typed-but-ignored parameters); don't flag them.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  // Static accessibility lint — the project gates on WCAG 2.2 AA, and
  // jsx-a11y catches the markup class of issues that axe can only find at
  // runtime on rendered DOM. Uses the plugin's flatConfigs (the legacy
  // `configs.recommended` is eslintrc-style and rejected by flat config).
  jsxA11y.flatConfigs.recommended,
  {
    // The tree scaffold — kit-managed at src/components/ui/tree.tsx now
    // (sync overwrites it, so it can never be lint-patched in place) —
    // implements the canonical WAI-ARIA treeview pattern, which
    // ChannelTree and the run browser's RunTree consume: focus lives on
    // the treeitems (roving tabindex), and a single keydown/keyup handler
    // on the tree container serves whichever item is focused via event
    // bubbling. jsx-a11y only inspects an element's own props, so it
    // cannot see the ancestor handler (or that the tree container is not
    // meant to be focusable) and false-positives on both. axe-core — the
    // runtime gate the e2e suite enforces — accepts the markup as
    // written.
    files: [
      'src/components/ui/tree.tsx',
      'src/components/ChannelTree.tsx',
      'src/components/browser/RunTree.tsx',
    ],
    rules: {
      'jsx-a11y/interactive-supports-focus': 'off',
      'jsx-a11y/click-events-have-key-events': 'off',
    },
  },
  {
    // Splitter is a role="separator" resize handle with tabindex + arrow-key
    // handling — the standard ARIA splitter pattern (same as browser
    // devtools and editors use). jsx-a11y classifies separator as
    // non-interactive and flags the focus/listeners; the ARIA spec permits
    // focusable separators in composite widgets, and axe does not flag it.
    files: ['src/components/Splitter.tsx'],
    rules: {
      'jsx-a11y/no-noninteractive-element-interactions': 'off',
      'jsx-a11y/no-noninteractive-tabindex': 'off',
    },
  },
  {
    // Registry code is upstream-managed (re-running `shadcn add` overwrites
    // it), so we don't lint-patch it. This addon's click-to-focus handler is
    // a convenience only — keyboard users reach the input by Tab — and the
    // component passes the e2e axe gate as shipped.
    files: ['src/components/ui/input-group.tsx'],
    rules: {
      'jsx-a11y/click-events-have-key-events': 'off',
      'jsx-a11y/no-noninteractive-element-interactions': 'off',
    },
  },
  {
    // The design kit's Label renders a bare <label> and forwards htmlFor
    // through props; the file is kit-managed (sync overwrites it), so the
    // rule's definition-site association can never be satisfied here.
    // Every app usage pairs the label with htmlFor on the control side.
    files: ['src/components/ui/label.tsx'],
    rules: {
      'jsx-a11y/label-has-associated-control': 'off',
    },
  },
  // Must stay last: switches off every ESLint rule that conflicts with
  // Prettier's formatting, so the two never fight.
  prettierConfig,
);
