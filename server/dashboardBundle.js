'use strict';

/**
 * The dashboard (React SPA) is built once, when the server starts, with esbuild.
 *
 * Source: dashboard/src/NN-name.jsx, one file per screen. They are joined in name
 * order into ONE scope (as the old single app.jsx was), so a component defined in
 * 02-ui.jsx is usable in 05-bookings.jsx without imports. Order matters only for
 * top-level code that runs at load (constants used by later constants); the last
 * file (14-app.jsx) renders the app.
 *
 * React and ReactDOM come from node_modules and are bundled in: no CDN, no Babel
 * in the browser. The result is served at /dashboard/app.<hash>.js (cached for a
 * year; a new build gets a new hash), and dashboard/index.html is served with the
 * script tag pointing at it. A build error stops the server from starting, so a
 * broken dashboard never goes live (Render keeps the previous version).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const esbuild = require('esbuild');

const DASHBOARD_DIR = path.join(__dirname, '..', 'dashboard');
const SRC_DIR = path.join(DASHBOARD_DIR, 'src');
const SCRIPT_MARKER = '<!-- dashboard bundle -->';

function sourceFiles() {
  return fs.readdirSync(SRC_DIR).filter(f => /^\d\d-[\w-]+\.jsx$/.test(f)).sort();
}

function build() {
  const files = sourceFiles();
  if (!files.length) throw new Error('dashboard/src has no NN-name.jsx files');
  const contents = [
    "import React from 'react';",
    // The global ReactDOM of the old CDN build had both createRoot (react-dom/client)
    // and createPortal (react-dom); the dashboard uses both.
    "import * as ReactDOMBase from 'react-dom';",
    "import { createRoot } from 'react-dom/client';",
    "const ReactDOM = { ...ReactDOMBase, createRoot };",
    ...files.map(f => `\n// ── ${f} ──\n` + fs.readFileSync(path.join(SRC_DIR, f), 'utf8')),
  ].join('\n');

  const result = esbuild.buildSync({
    stdin: { contents, loader: 'jsx', resolveDir: SRC_DIR, sourcefile: 'dashboard.jsx' },
    bundle: true,
    format: 'iife',
    minify: true,
    target: ['es2019'],
    jsx: 'transform',
    define: { 'process.env.NODE_ENV': '"production"' },
    sourcemap: 'external',
    outfile: 'app.js', // name only: write is false
    write: false,
    logLevel: 'silent',
  });

  const js = result.outputFiles.find(f => f.path.endsWith('.js')).text;
  const map = result.outputFiles.find(f => f.path.endsWith('.map')).text;
  const hash = crypto.createHash('sha256').update(js).digest('hex').slice(0, 12);
  const name = `app.${hash}.js`;
  const html = fs.readFileSync(path.join(DASHBOARD_DIR, 'index.html'), 'utf8');
  if (!html.includes(SCRIPT_MARKER)) throw new Error(`dashboard/index.html is missing ${SCRIPT_MARKER}`);

  return {
    name,
    js: `${js}\n//# sourceMappingURL=${name}.map\n`,
    map,
    html: html.replace(SCRIPT_MARKER, `<script src="/dashboard/${name}"></script>`),
  };
}

// Express routes for the bundle and the page that loads it. Mount before
// express.static('dashboard') so index.html is never served untemplated.
function routes(express) {
  const bundle = build();
  const router = express.Router();
  const page = (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.type('html').send(bundle.html);
  };
  router.get(['/dashboard', '/dashboard/', '/dashboard/index.html'], page);
  router.get(`/dashboard/${bundle.name}`, (req, res) => {
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.type('application/javascript').send(bundle.js);
  });
  router.get(`/dashboard/${bundle.name}.map`, (req, res) => {
    res.type('application/json').send(bundle.map);
  });
  return router;
}

// React / ReactDOM functions the source calls (React.x, ReactDOM.x)
function usedReactApis() {
  const src = sourceFiles().map(f => fs.readFileSync(path.join(SRC_DIR, f), 'utf8')).join('\n');
  const names = re => [...new Set([...src.matchAll(re)].map(m => m[1]))];
  return { React: names(/\bReact\.(\w+)/g), ReactDOM: names(/\bReactDOM\.(\w+)/g) };
}

module.exports = { build, routes, sourceFiles, usedReactApis, SCRIPT_MARKER };
