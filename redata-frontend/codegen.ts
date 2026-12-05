import type { CodegenConfig } from '@graphql-codegen/cli';

// Generates TypeScript types from the server's GraphQL schema (the single
// source of truth lives in the Go module) and from the operations declared
// in src/api/operations.ts. Run `yarn codegen` after touching either; the
// generated file is committed so `yarn build` (and the Docker image build)
// works without this step.
const config: CodegenConfig = {
  schema: '../redata-server/graph/schemas/schema.graphqls',
  documents: 'src/api/operations.ts',
  generates: {
    'src/api/generated/graphql.ts': {
      // Only typescript-operations: it emits self-contained types for the
      // operations in src/api/operations.ts (including the input types they
      // use). The plain `typescript` plugin would duplicate those inputs.
      plugins: ['typescript-operations'],
    },
  },
};

export default config;
