import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'

const local = {
    rules: {
        'no-comments': {
            meta: {
                type: 'suggestion',
                schema: [],
                messages: {
                    found: 'No comments. Say it in the code or in '
                        + 'the commit.',
                },
            },
            create(context) {
                const kept = /eslint-|@ts-(expect-error|ignore|nocheck)|^\/\s*</
                return {
                    Program() {
                        for (const c of context.sourceCode.getAllComments()) {
                            if (c.type === 'Shebang' || kept.test(c.value)) {
                                continue
                            }
                            context.report({ loc: c.loc, messageId: 'found' })
                        }
                    },
                }
            },
        },
        'no-dashes': {
            meta: {
                type: 'suggestion',
                schema: [],
                messages: {
                    found: 'No em dash or en dash. Say it with a comma, '
                        + 'a colon or a new sentence.',
                },
            },
            create(context) {
                return {
                    Program() {
                        const { sourceCode } = context
                        const dashes = /[\u2014\u2013]/g
                        for (const dash of sourceCode.text.matchAll(dashes)) {
                            context.report({
                                loc: sourceCode.getLocFromIndex(dash.index),
                                messageId: 'found',
                            })
                        }
                    },
                }
            },
        },
    },
}

export default tseslint.config(
    { ignores: ['dist', 'node_modules'] },
    {
        files: ['**/*.{ts,tsx,js,mjs}'],
        plugins: { local },
        rules: {
            'local/no-comments': 'error',
            'local/no-dashes': 'error',
        },
    },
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
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-unused-vars': [
                'warn',
                { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
            ],
        },
    },
    {
        extends: [js.configs.recommended],
        files: ['**/*.mjs'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: globals.node,
        },
        rules: {
            'no-unused-vars': [
                'warn',
                { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
            ],
        },
    },
)
