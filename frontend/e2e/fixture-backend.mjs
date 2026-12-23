#!/usr/bin/env node
// A tiny HTTP server that returns JSON fixtures for the dashboard's read endpoints.
// Used by Playwright tests so the dashboard renders without a real backend.

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');

const PORT = process.env.E2E_FIXTURE_PORT || 3001;
const FIXTURES_DIR = resolve(__dirname, 'fixtures');

function loadFixture(name) {
  const path = resolve(FIXTURES_DIR, `${name}.json`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

const fixtures = {
  '/v1/config': loadFixture('config'),
  '/v1/submissions': loadFixture('submissions'),
  '/v1/submissions/new': loadFixture('submissions-new'),
  '/v1/reexecutors': loadFixture('reexecutors'),
  '/v1/challenges': loadFixture('challenges'),
  '/v1/taxonomy': loadFixture('taxonomy'),
  '/v1/reports/verification-rates': loadFixture('verification-rates'),
  '/v1/artifacts/': loadFixture('artifacts'),
  '/proof': loadFixture('proof'),
  '/attestation': loadFixture('attestation'),
};

function matchRoute(pathname) {
  // Exact matches first
  if (fixtures[pathname]) return fixtures[pathname];

  // Dynamic routes
  if (pathname.startsWith('/v1/submissions/') && pathname !== '/v1/submissions/new') {
    const id = pathname.split('/v1/submissions/')[1];
    if (!id.includes('/')) return fixtures['/v1/submissions/:id'];
  }
  if (pathname.startsWith('/v1/reexecutors/') && pathname !== '/v1/reexecutors/register') {
    return fixtures['/v1/reexecutors/:id'];
  }
  if (pathname.startsWith('/v1/artifacts/')) {
    return fixtures['/v1/artifacts/:hash'];
  }

  return null;
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const fixture = matchRoute(url.pathname);

  // CORS headers for local dashboard
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (!fixture) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
    return;
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(fixture));
});

server.listen(PORT, () => {
  console.log(`Fixture backend listening on http://localhost:${PORT}`);
});

process.on('SIGTERM', () => server.close());
process.on('SIGINT', () => server.close());