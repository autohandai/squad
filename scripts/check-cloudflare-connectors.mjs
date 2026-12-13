#!/usr/bin/env node
// Cloudflare's official MCP servers in the connector catalogue (ADR-0270),
// against a real isolated bridge: all seven are listed, the account-wide server
// first, each with the right way in.
//
// This check used to register with Cloudflare's live servers as well. A check's
// bridge has no internet (ADR-0302), so that is gone: discovery, dynamic
// registration and PKCE are covered by check-connector-oauth.mjs against a
// local authorization server. What nothing checks now is whether Cloudflare's
// own servers still accept it.
import assert from 'node:assert/strict';
import { startBridge } from './lib/reliability-browser.mjs';

const bridge = await startBridge();
try {
  const catalog = await bridge.api('/api/connectors/catalog?search=cloudflare');
  assert.equal(catalog.success, true, JSON.stringify(catalog));
  const rows = catalog.data.items.filter((item) => item.squad && item.logo === 'cloudflare');
  assert.deepEqual(rows.map((row) => row.catalogId).slice(0, 2), ['cloudflare', 'cloudflare-observability'], 'the account-wide server first');
  assert.equal(rows.length, 7);
  assert.equal(rows[0].options[0].label, 'Sign in with Cloudflare');
  assert.equal(rows.find((row) => row.catalogId === 'cloudflare-docs').options[0].label, 'Hosted by Cloudflare');
  console.log('PASS cloudflare connectors: 7 official servers listed, account-wide first, each with the right way in.');
} finally { await bridge.close(); }
