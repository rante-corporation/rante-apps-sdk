'use strict';
// Repository-level checks: copies stay identical, the JSON Schemas agree with the CLI and the docs, the examples and
// the conformance cases are valid.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SCOPES, FIELDS } = require('../packages/cli/lib/manifest');
const { packFolder, parseManifestBytes } = require('../packages/cli/lib/package');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p));

test('the bundle examples ship the current SDK, byte for byte', () => {
  for (const example of ['hello-bundle', 'notes-bundle']) {
    assert.equal(Buffer.compare(read(`examples/${example}/rante-sdk.js`), read('packages/sdk/rante-sdk.js')), 0,
      `copy packages/sdk/rante-sdk.js to examples/${example}/rante-sdk.js`);
  }
});

test('package versions agree with the file headers', () => {
  const sdk = JSON.parse(read('packages/sdk/package.json'));
  const cli = JSON.parse(read('packages/cli/package.json'));
  assert.match(read('packages/sdk/rante-sdk.js').toString(), new RegExp(`Rante Apps SDK ${sdk.version.replace(/\./g, '\\.')} `));
  assert.match(read('packages/sdk/rante-sdk.js').toString(), new RegExp(`var VERSION = '${sdk.version}'`));
  assert.match(read('packages/sdk/rante-host.js').toString(), new RegExp(`var VERSION = '${sdk.version}'`));
  assert.equal(require('../packages/sdk/rante-sdk.js').version, sdk.version);
  assert.equal(require('../packages/cli/lib/cli').VERSION, cli.version);
});

test('the JSON Schema lists the same fields and permissions as the CLI', () => {
  const schema = JSON.parse(read('schema/manifest.schema.json'));
  assert.deepEqual(Object.keys(schema.properties).sort(), FIELDS.slice().sort());
  assert.deepEqual(schema.properties.permissions.items.enum.slice().sort(), Object.keys(SCOPES).sort());
  assert.equal(schema.additionalProperties, false);
});

test('every permission is documented', () => {
  const doc = read('docs/manifest.md').toString();
  for (const scope of Object.keys(SCOPES)) assert.ok(doc.includes('`' + scope + '`'), scope);
});

test('the examples are valid', () => {
  for (const example of ['hello-bundle', 'notes-bundle']) {
    const packed = packFolder(path.join(root, 'examples', example));
    assert.deepEqual(packed.errors, [], example);
    assert.equal(packed.ok, true, example);
  }
  const external = parseManifestBytes(read('examples/hello-external/manifest.json'));
  assert.deepEqual(external.errors, []);
});

test('the token conformance cases are well formed', () => {
  const doc = JSON.parse(read('conformance/tokens.json'));
  const codes = [null, 'missing_token', 'invalid_token', 'token_expired', 'tenant_not_allowed', 'insufficient_scope'];
  const names = new Set();
  for (const c of doc.cases) {
    assert.ok(codes.includes(c.expect), `${c.name}: expect ${JSON.stringify(c.expect)}`);
    assert.ok(!names.has(c.name), `duplicate case ${c.name}`);
    names.add(c.name);
    if (c.sign !== undefined) assert.ok(['key-1', 'other-key', 'es256', 'hs256-public-key', 'none'].includes(c.sign), c.name);
    for (const k of Object.keys(c)) assert.ok(['name', 'expect', 'principal', 'claims', 'header', 'sign', 'tamper', 'raw', 'options'].includes(k), `${c.name}: ${k}`);
  }
  const doc2 = read('docs/tokens.md').toString();
  for (const code of codes.filter(Boolean)) assert.ok(doc2.includes('`' + code + '`'), code);
});

test('the event conformance cases are well formed', () => {
  const doc = JSON.parse(read('conformance/events.json'));
  const codes = [null, 'invalid_request', 'invalid_key', 'authentication_failed', 'invalid_issuer', 'invalid_audience'];
  const signs = ['es256', 'es256-second', 'other-key', 'rs256', 'hs256-public-key', 'none'];
  const fields = ['name', 'expect', 'claims', 'header', 'sign', 'tamper', 'raw', 'pad', 'options', 'event', 'challengeResponse'];
  const options = ['appId', 'issuer', 'maxAgeSeconds', 'clockSkewSeconds'];
  const names = new Set();
  for (const c of doc.cases) {
    assert.ok(codes.includes(c.expect), `${c.name}: expect ${JSON.stringify(c.expect)}`);
    assert.ok(!names.has(c.name), `duplicate case ${c.name}`);
    names.add(c.name);
    if (c.sign !== undefined) assert.ok(signs.includes(c.sign), c.name);
    for (const k of Object.keys(c)) assert.ok(fields.includes(k), `${c.name}: ${k}`);
    for (const k of Object.keys(c.options || {})) assert.ok(options.includes(k), `${c.name}: option ${k}`);
    if (c.event !== undefined || c.challengeResponse !== undefined) {
      assert.equal(c.expect, null, `${c.name}: only an accepted case has a result`);
    }
  }
  const text = read('docs/events.md').toString();
  for (const code of codes.filter(Boolean)) assert.ok(text.includes('`' + code + '`'), code);
  assert.ok(text.includes('`' + doc.issuer + '`'), 'docs/events.md names the issuer');
});

test('the events JSON Schema and docs/events.md have the same event types', () => {
  const schema = JSON.parse(read('schema/events.schema.json'));
  const conformance = JSON.parse(read('conformance/events.json'));
  const doc = read('docs/events.md').toString();
  const prefix = 'urn:rante:app-events:';
  const events = schema.properties.events;
  assert.equal(events.minProperties, 1);
  assert.equal(events.maxProperties, 1);
  const types = Object.keys(events.properties).map((urn) => {
    assert.ok(urn.startsWith(prefix), urn);
    const name = urn.slice(prefix.length);
    assert.equal(events.properties[urn].$ref, '#/$defs/' + name, urn);
    assert.ok(schema.$defs[name], '$defs/' + name);
    return name;
  });
  const documented = [...doc.matchAll(/^### `([a-z0-9_.]+)`$/gm)].map((m) => m[1]);
  assert.deepEqual(documented.slice().sort(), types.slice().sort());

  assert.equal(schema.properties.iss.const, conformance.issuer);
  assert.deepEqual(schema.required.slice().sort(), Object.keys(conformance.claims).sort());
  for (const urn of Object.keys(conformance.claims.events)) assert.ok(urn in events.properties, urn);

  // Every accepted case of a known type carries the data its schema requires.
  const required = (def) => (def.required || []).concat(def.$ref ? required(schema.$defs[def.$ref.slice('#/$defs/'.length)]) : []);
  for (const c of conformance.cases) {
    if (!c.event || !types.includes(c.event.type)) continue;
    for (const k of required(schema.$defs[c.event.type])) assert.ok(k in c.event.data, `${c.name}: data.${k}`);
  }
});

test('text files are ASCII, without stray control characters', () => {
  const skip = new Set(['.git', 'node_modules']);
  const bad = [];
  (function walk(dir) {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(d.name)) continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (/\.(js|json|md|ts|html|css|svg|yml)$/.test(d.name)) {
        const b = fs.readFileSync(p);
        for (let i = 0; i < b.length; i++) {
          if (b[i] >= 0x80 || (b[i] < 0x20 && b[i] !== 0x0a && b[i] !== 0x0d && b[i] !== 0x09)) {
            bad.push(`${path.relative(root, p)} byte ${i}`);
            break;
          }
        }
      }
    }
  })(root);
  assert.deepEqual(bad, []);
});
