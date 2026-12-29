'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateManifest, SCOPES } = require('../lib/manifest');
const { bundleManifest, externalManifest } = require('./helpers');

function fields(errors) {
  return errors.map((e) => e.field);
}

test('accepts a bundle manifest and an external manifest', () => {
  assert.deepEqual(validateManifest(bundleManifest()), []);
  assert.deepEqual(validateManifest(externalManifest()), []);
  assert.deepEqual(validateManifest(bundleManifest({
    $schema: 'https://example.com/schema.json',
    description: 'Line one.\nLine two.',
    author: { name: 'Contoso Ltd', email: 'apps@contoso.example', url: 'https://contoso.example' },
    permissions: Object.keys(SCOPES),
    connect: ['https://api.contoso.example', 'wss://live.contoso.example:8443', 'https://*.cdn.contoso.example'],
    version: '10.20.30-beta.1'
  })), []);
});

test('needs the required fields', () => {
  const errors = validateManifest({});
  for (const f of ['manifestVersion', 'id', 'name', 'version', 'hosting']) assert.ok(fields(errors).includes(f), f);
  assert.equal(validateManifest(null)[0].message, 'manifest.json must contain a JSON object.');
  assert.equal(validateManifest([])[0].field, '');
});

test('refuses unknown fields, including typos', () => {
  const errors = validateManifest(bundleManifest({ permisions: [] }));
  assert.deepEqual(fields(errors), ['permisions']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ author: { name: 'A', twitter: '@a' } }))), ['author.twitter']);
});

test('checks the app id', () => {
  assert.deepEqual(fields(validateManifest(bundleManifest({ id: 'contoso.app' }))), ['id']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ id: '00000000-0000-0000-0000-000000000000' }))), ['id']);
  assert.deepEqual(validateManifest(bundleManifest({ id: '3F2B8C1E-7D4A-4E9B-A6C5-1D2E3F4A5B6C' })), []);
});

test('checks the version is semantic', () => {
  for (const v of ['1.0.0', '0.0.1', '1.2.3-rc.1', '1.2.3-0a', '1.2.3-x-y']) assert.deepEqual(validateManifest(bundleManifest({ version: v })), [], v);
  for (const v of ['1.0', 'v1.0.0', '01.0.0', '1.0.0-01', '1.0.0+build', '1.0.0-', '1.0.0-a..b', 1]) {
    assert.deepEqual(fields(validateManifest(bundleManifest({ version: v }))), ['version'], String(v));
  }
});

test('checks text fields', () => {
  assert.deepEqual(fields(validateManifest(bundleManifest({ name: '' }))), ['name']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ name: ' Padded' }))), ['name']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ name: 'x'.repeat(61) }))), ['name']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ name: 'Bad' + String.fromCharCode(0x202e) + 'name' }))), ['name']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ name: 'Tab' + String.fromCharCode(9) + 'name' }))), ['name']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ description: 'x'.repeat(501) }))), ['description']);
});

test('a bundle entry point is an HTML file inside the package', () => {
  assert.deepEqual(validateManifest(bundleManifest({ entryPoint: 'app/index.htm' })), []);
  for (const e of ['../index.html', '/index.html', 'index.js', 'app/', 'index.html?x=1']) {
    assert.deepEqual(fields(validateManifest(bundleManifest({ entryPoint: e }))), ['entryPoint'], e);
  }
  const hint = validateManifest(bundleManifest({ entryPoint: 'https://app.example.com/' }))[0].message;
  assert.match(hint, /set "hosting" to "external"/);
});

test('an external entry point is a public https URL', () => {
  for (const e of ['http://app.example.com', 'https://localhost:3000', 'https://127.0.0.1/', 'https://[::1]/',
    'https://user:pw@app.example.com', 'https://app.example.com/#x', 'https://intranet/', 'app.example.com', 'https://a b.com',
    'https://localhost./', 'https://intranet./', 'https://app.example.com./', 'https://localhost%2E/', 'https://127.1/',
    'https://0x7f.1/', 'https://app.example.123/']) {
    assert.deepEqual(fields(validateManifest(externalManifest({ entryPoint: e }))), ['entryPoint'], e);
  }
  assert.deepEqual(validateManifest(externalManifest({ entryPoint: 'https://app.example.com:8443/rante?tenant=1' })), []);
  assert.deepEqual(validateManifest(externalManifest({ entryPoint: 'https://app.xn--zckzah/' })), []);
});

test('icons: a file in the package for bundles, an https URL for external apps', () => {
  assert.deepEqual(fields(validateManifest(bundleManifest({ icon: 'icon.gif' }))), ['icon']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ icon: 'https://cdn.example.com/i.png' }))), ['icon']);
  assert.deepEqual(fields(validateManifest(externalManifest({ icon: 'icon.png' }))), ['icon']);
  assert.deepEqual(fields(validateManifest(externalManifest({ icon: 'https://localhost./icon.png' }))), ['icon']);
});

test('author: an email address without control or invisible characters, and a public https URL', () => {
  const withAuthor = (author) => bundleManifest({ author: Object.assign({ name: 'A' }, author) });
  assert.deepEqual(validateManifest(withAuthor({ email: 'apps@contoso.example' })), []);
  assert.deepEqual(validateManifest(withAuthor({ email: 'j' + String.fromCharCode(0xf6) + 'rg@contoso.example' })), []);
  for (const c of [0x01, 0x1b, 0x85, 0x9f, 0x200b, 0x202e, 0xfeff]) {
    const email = 'apps' + String.fromCharCode(c) + '@contoso.example';
    assert.deepEqual(fields(validateManifest(withAuthor({ email }))), ['author.email'], c.toString(16));
  }
  assert.deepEqual(fields(validateManifest(withAuthor({ url: 'https://contoso.example./' }))), ['author.url']);
});

test('permissions must be known scopes, listed once', () => {
  assert.deepEqual(fields(validateManifest(bundleManifest({ permissions: ['user.read', 'files.write'] }))), ['permissions[1]']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ permissions: ['user.read', 'user.read'] }))), ['permissions[1]']);
  assert.deepEqual(fields(validateManifest(bundleManifest({ permissions: 'user.read' }))), ['permissions']);
});

test('data permissions: the nine graph: and appdata. scopes are accepted, for bundle and external apps', () => {
  const data = ['graph:me.read', 'graph:users.read', 'graph:groups.read', 'graph:departments.read', 'graph:legalentities.read',
    'graph:drive.read', 'graph:drive.write', 'appdata.user', 'appdata.tenant'];
  for (const scope of data) assert.ok(Object.keys(SCOPES).includes(scope), scope);
  assert.deepEqual(validateManifest(bundleManifest({ permissions: data })), []);
  assert.deepEqual(validateManifest(externalManifest({ permissions: data })), []);
  const twice = validateManifest(bundleManifest({ permissions: ['graph:drive.read', 'graph:drive.read'] }));
  assert.deepEqual(twice.map((e) => [e.code, e.field]), [['manifest_invalid', 'permissions[1]']]);
});

test('other graph: permissions are not available to hosted apps yet', () => {
  for (const scope of ['graph:me.write', 'graph:users.write', 'graph:groups.write', 'graph:roles.read', 'graph:companies.read',
    'graph:formsync.read', 'graph:fatca.read', 'graph:context', 'graph:', 'graph:drive.admin']) {
    assert.deepEqual(validateManifest(bundleManifest({ permissions: ['user.read', scope] })), [
      { code: 'permission_not_available', field: 'permissions[1]', message: `${scope} is not available to hosted apps yet.` }
    ], scope);
  }
  // A name that is not printable ASCII is quoted, so the message never carries control characters.
  const odd = validateManifest(externalManifest({ permissions: ['graph:x' + String.fromCharCode(0x1b)] }));
  assert.deepEqual(odd.map((e) => e.code), ['permission_not_available']);
  assert.equal(odd[0].message, '"graph:x\\u001b" is not available to hosted apps yet.');
  // Only the lower-case graph: prefix names a Rante Graph permission; other unknown names stay manifest_invalid.
  for (const scope of ['Graph:me.read', 'appdata.admin', 'appdata', 'graph.me.read']) {
    assert.deepEqual(validateManifest(bundleManifest({ permissions: [scope] })).map((e) => e.code), ['manifest_invalid'], scope);
  }
});

test('connect refuses Rante\'s own addresses, as it refuses local host names', () => {
  const message = "Rante's own addresses can't be in connect; call Rante through the host bridge.";
  for (const c of ['https://rante.com', 'https://api.rante.com', 'https://graph.rante.com', 'https://acct.drive.rante.com',
    'https://x.blob.rante.com', 'wss://live.rante.com:8443', 'wss://live.eu.rante.com:8443', 'https://xn--bcher-kva.rante.com',
    'https://*.rante.com', 'https://*.gallerycdn.rante.com']) {
    assert.deepEqual(validateManifest(bundleManifest({ connect: ['https://api.contoso.example', c] })), [
      { code: 'connect_host_not_allowed', field: 'connect[1]', message }
    ], c);
  }
  for (const c of ['https://notrante.com', 'https://rante.com.contoso.example', 'https://myrante.com', 'https://rante.co']) {
    assert.deepEqual(validateManifest(bundleManifest({ connect: [c] })), [], c);
  }
  // Upper case is not an origin at all: one error, not two.
  assert.deepEqual(validateManifest(bundleManifest({ connect: ['https://API.RANTE.COM'] })).map((e) => [e.code, e.field]),
    [['manifest_invalid', 'connect[0]']]);
});

test('connect lists origins for bundle apps only', () => {
  const bad = ['https://api.example.com/path', 'http://api.example.com', 'https://API.example.com', 'https://*.com',
    'https://localhost', 'https://api.example.com:0', 'https://api.example.com:70000', 'ftp://x.example.com', '*'];
  for (const c of bad) assert.equal(fields(validateManifest(bundleManifest({ connect: [c] })))[0], 'connect[0]', c);
  assert.deepEqual(fields(validateManifest(bundleManifest({ connect: ['https://a.example.com', 'https://a.example.com'] }))), ['connect[1]']);
  assert.deepEqual(fields(validateManifest(externalManifest({ connect: ['https://a.example.com'] }))), ['connect']);
  const many = Array.from({ length: 21 }, (_, i) => `https://h${i}.example.com`);
  assert.deepEqual(fields(validateManifest(bundleManifest({ connect: many }))), ['connect']);
});
