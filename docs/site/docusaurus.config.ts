import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

// Site URL: the site ships inside the re:Data server image and is served
// same-origin at /docs (REDATA_DOCS_DIR); baseUrl is the mount point, and
// the empty routeBasePath puts docs at <baseUrl>/<page> (no /docs/docs
// doubling — docs/index.md is the /docs/ landing). The Pages workflow
// (.github/workflows/pages.yml) overrides the mount point with
// PAGES_BASE_URL=/redata/ to publish the same tree as a project site:
// docs at /redata/<page>, docs/index.md as the /redata/ landing. PAGES_URL
// can override the canonical host; the default already is the Pages host.
const config: Config = {
  url: process.env.PAGES_URL ?? 'https://invalidopc0de.github.io',
  baseUrl: process.env.PAGES_BASE_URL ?? '/docs/',
  title: 're:Data',
  tagline: 'Self-hosted storage for hardware test data',
  // Contract-grade docs: broken links fail the build.
  onBrokenLinks: 'throw',
  markdown: {
    hooks: {
      onBrokenMarkdownLinks: 'throw',
    },
  },
  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },
  presets: [
    [
      'classic',
      {
        docs: {
          routeBasePath: '',
          sidebarPath: './sidebars.ts',
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],
};

export default config;
