import apify from '@apify/eslint-config/js.js';
import prettier from 'eslint-config-prettier';

export default [{ ignores: ['**/dist', 'node_modules/**', 'storage/**', 'eslint.config.js'] }, ...apify, prettier];
