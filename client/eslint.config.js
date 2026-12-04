import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export const privacyGuardRules = {
  'no-restricted-globals': [
    'error',
    {
      name: 'fetch',
      message: 'Direct fetch() is forbidden. Use guardedFetch() from src/guard/.'
    },
    {
      name: 'XMLHttpRequest',
      message: 'XMLHttpRequest is forbidden. Use guardedFetch() from src/guard/.'
    },
    {
      name: 'WebSocket',
      message: 'Direct WebSocket is forbidden by DataShadow privacy policy.'
    },
    {
      name: 'EventSource',
      message: 'Direct EventSource is forbidden by DataShadow privacy policy.'
    }
  ],
  'no-restricted-syntax': [
    'error',
    {
      selector:
        "MemberExpression[object.name=/^(window|globalThis|self)$/][property.name='fetch']",
      message:
        'Direct fetch() via window/globalThis/self is forbidden outside src/guard/.'
    },
    {
      selector: "MemberExpression[object.name='navigator'][property.name='sendBeacon']",
      message: 'navigator.sendBeacon is forbidden.'
    },
    {
      selector: "CallExpression[callee.name='eval']",
      message: 'eval() is forbidden by strict CSP policy.'
    },
    {
      selector: "NewExpression[callee.name='Function']",
      message: 'new Function() is forbidden by strict CSP policy.'
    },
    {
      selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
      message: 'dangerouslySetInnerHTML is forbidden.'
    },
    {
      selector: 'Literal[value=/^https?:\\/\\//i]',
      message: 'External HTTP/HTTPS URLs (CDNs/trackers) are forbidden in client source.'
    }
  ]
};

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.browser
      }
    },
    rules: {
      ...privacyGuardRules
    }
  },
  {
    files: ['src/guard/**/*.{ts,tsx}', 'src/offline/sw*.ts'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "MemberExpression[object.name='navigator'][property.name='sendBeacon']",
          message: 'navigator.sendBeacon is forbidden.'
        },
        {
          selector: "CallExpression[callee.name='eval']",
          message: 'eval() is forbidden by strict CSP policy.'
        },
        {
          selector: "NewExpression[callee.name='Function']",
          message: 'new Function() is forbidden by strict CSP policy.'
        },
        {
          selector: 'Literal[value=/^https?:\\/\\//i]',
          message:
            'External HTTP/HTTPS URLs (CDNs/trackers) are forbidden in client source.'
        }
      ]
    }
  },
  {
    files: ['src/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "MemberExpression[object.name=/^(window|globalThis|self)$/][property.name='fetch']",
          message:
            'Direct fetch() via window/globalThis/self is forbidden outside src/guard/.'
        },
        {
          selector:
            "MemberExpression[object.name='navigator'][property.name='sendBeacon']",
          message: 'navigator.sendBeacon is forbidden.'
        }
      ]
    }
  }
);
