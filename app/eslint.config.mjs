// Lint rules for the app. UI Kit only accepts components from @forge/react, so React DOM elements
// and the deprecated @forge/ui package are banned here as well as in review.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['node_modules/', '.forge/', 'dist/', 'coverage/', 'static/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: '@forge/ui', message: '@forge/ui is deprecated. Use @forge/react (UI Kit).' },
            { name: 'react-dom', message: 'UI Kit renders through @forge/react, not the DOM.' },
          ],
        },
      ],
    },
  },
  {
    // Node scripts run by hand (npm run sample:embed).
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { console: 'readonly' } },
  },
  {
    // The engine is pure: the same data always gives the same schedule (data dictionary, Validation
    // rules, "Scenario"). No clock, no randomness, no Forge or I/O inside it.
    files: ['src/engine/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']", message: 'The engine never reads the clock.' },
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: 'The engine never reads the clock.' },
        { selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']", message: 'The engine has no randomness.' },
        { selector: "CallExpression[callee.name='randomUUID']", message: 'The engine makes no IDs; the planning layer does.' },
      ],
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['@forge/*', 'node:*', '../planning/*', '../jobs/*', '../db/*'], message: 'The engine is pure: no Forge, Node or I/O imports.' }] },
      ],
    },
  },
  {
    files: ['src/frontend/**/*.tsx'],
    rules: {
      // Lower-case JSX tags are HTML elements, which UI Kit cannot render.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'JSXOpeningElement[name.type="JSXIdentifier"][name.name=/^[a-z]/]',
          message: 'UI Kit only renders @forge/react components, not HTML elements.',
        },
      ],
    },
  },
);
