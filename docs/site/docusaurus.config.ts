import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

// Site URL: the site ships inside the re:Data server image and is served
// same-origin at /docs (REDATA_DOCS_DIR); baseUrl is the mount point, and
// the empty routeBasePath puts docs at <baseUrl>/<page> (no /docs/docs
// doubling — docs/index.md is the /docs/ landing). For a GitHub Pages
// project-site publish, set baseUrl back to '/redata/' and routeBasePath
// to 'docs'.
const config: Config = {
  url: 'https://invalidopc0de.github.io',
  baseUrl: '/docs/',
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
