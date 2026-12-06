import type { CodegenConfig } from '@graphql-codegen/cli';

// Generates TypeScript types from the server's GraphQL schema (the single
// source of truth lives in the Go module) and from the operations declared
// in src/api/operations.ts. Run `bun run codegen` after touching either; the
// generated file is committed so `bun run build` (and the Docker image build)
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
      config: {
        // Int64 travels as a JSON number; the server only emits values well
        // inside JS's safe-integer range (sizes, row counts).
        scalars: {
          Int64: 'number',
        },
      },
    },
  },
};

export default config;
