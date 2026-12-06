// Regenerates docs/site/docs/api/schema.md from the server's GraphQL schema —
// the single source of truth (redata-server/graph/schemas/schema.graphqls).
// Runs automatically before `yarn start` / `yarn build` (prestart/prebuild);
// run `yarn sync-schema` manually after changing the schema and commit the
// result. Generated output is committed so reviewers see schema changes in
// diffs.
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const schemaPath = resolve(here, '../../../redata-server/graph/schemas/schema.graphqls');
const outPath = resolve(here, '../docs/api/schema.md');

const schema = readFileSync(schemaPath, 'utf8').trimEnd();

const out = `# GraphQL Schema

<!-- GENERATED FILE — do not edit by hand.
     Source: redata-server/graph/schemas/schema.graphqls
     Regenerate: cd docs/site && yarn sync-schema (also runs on start/build). -->

\`\`\`graphql
${schema}
\`\`\`
`;

writeFileSync(outPath, out);
console.log(`synced GraphQL schema -> ${outPath}`);
