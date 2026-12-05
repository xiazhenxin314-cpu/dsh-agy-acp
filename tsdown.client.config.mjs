import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsdown';
import pkg from './package.json' with { type: 'json' };

const BASELINE_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
];

const extraExternals = pkg.dsh?.client?.external ?? [];
const CLIENT_EXTERNALS = [...new Set([...BASELINE_EXTERNALS, ...extraExternals])];

/** Minifies CSS template literals in client style modules at build time (zero runtime CPU). */
const minifyCssTemplatesPlugin = {
  name: 'minify-css-templates',
  transform(code, id) {
    if (!/(?:styles(?:-[a-z]+)?|[a-z-]+-css(?:-[a-z]+)?)\.ts$/.test(id)) return null;
    const minified = code.replace(/`([^`$\\]*(?:\\.[^`$\\]*)*)`/g, (full, body) => {
      if (!body.includes('{') || !body.includes('}')) return full;
      const compact = body
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\s*\n\s*/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      return `\`${compact}\``;
    });
    return minified === code ? null : { code: minified, map: null };
  },
};

export default defineConfig({
  entry: { client: fileURLToPath(new URL('./src/client/index.tsx', import.meta.url)) },
  outDir: fileURLToPath(new URL('./lib', import.meta.url)),
  tsconfig: './tsconfig.client.json',
  format: ['cjs'],
  platform: 'neutral',
  target: 'es2022',
  dts: false,
  minify: true,
  sourcemap: true,
  clean: false,
  plugins: [minifyCssTemplatesPlugin],
  deps: {
    neverBundle: CLIENT_EXTERNALS,
    alwaysBundle: (id) => !CLIENT_EXTERNALS.includes(id),
  },
  inputOptions: {
    platform: 'browser',
    resolve: {
      conditionNames: ['browser', 'import', 'require', 'default'],
    },
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
  },
  outputOptions: {
    entryFileNames: 'client.js',
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => {`,
    footer: 'return module.exports; } });',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    codeSplitting: false,
  },
});
