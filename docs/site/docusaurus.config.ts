import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

// Site URL: GitHub Pages project-site convention for this repo. The site
// is not deployed yet — update url/baseUrl if it gets published elsewhere.
const config: Config = {
  url: 'https://invalidopc0de.github.io',
  baseUrl: '/redata/',
  title: 'reData',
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
          routeBasePath: 'docs',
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
