import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  redataSidebar: [
    'index',
    {
      type: 'category',
      label: 'User guide',
      collapsed: false,
      items: [
        'guide/index',
        'guide/getting-started',
        'guide/managing-runs',
        'guide/ingesting-timeseries',
        'guide/exploring-and-plotting',
        'guide/python-client',
      ],
    },
    {
      type: 'category',
      label: 'GraphQL API',
      collapsed: false,
      items: ['api/index', 'api/queries', 'api/mutations', 'api/schema'],
    },
    'architecture',
    'development',
    'docs-policy',
  ],
};

export default sidebars;
