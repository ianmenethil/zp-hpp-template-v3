import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(globalIgnores(['.wrangler', 'worker-configuration.d.ts']), {
  files: ['**/*.ts'],
  extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
  languageOptions: {
    parserOptions: {
      // Type-aware rules such as no-floating-promises read their types from the tsconfig that includes each file.
      projectService: true,
      tsconfigRootDir: import.meta.dirname,
    },
  },
});
