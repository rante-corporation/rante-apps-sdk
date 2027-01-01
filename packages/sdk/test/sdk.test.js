'use strict';
// Tests the SDK (app side) against the reference host bridge, in two fake windows that deliver postMessage the way
// browsers do: asynchronously, with origin and source set by the sender, dropped when the target origin differs,
// and with transferred MessagePorts (Node's real MessageChannel).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Rante = require('../rante-sdk.js');
const RanteHost = require('../rante-host.js');

const HOST_ORIGIN = 'https://portal.rante.com';
const APP_ORIGIN = 'https://3f2b8c1e7d4a4e9ba6c51d2e3f4a5b6c.gallerycdn.rante.com';
const APP = { id: '3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c', version: '1.0.0' };

class FakeWindow {
  // origin 'null' is an opaque origin (a sandboxed document without allow-same-origin); options.search is the query of
  // the window's own address, as location.search gives it, and options.locationOrigin the origin of that address, as
  // location.origin gives it (a sandboxed document's address still has the gallery origin).
  constructor(origin, options) {
    this.origin = origin;
    this.location = { search: (options && options.search) || '', origin: (options && options.locationOrigin) || origin };
    this.received = [];
    this.listeners = new Set();
    this.handlers = {}; // other events: error, unhandledrejection
    this.parent = this;
    this.setTimeout = setTimeout;
    this.clearTimeout = clearTimeout;
    this.setInterval = setInterval;
    this.clearInterval = clearInterval;
    this.crypto = globalThis.crypto;
    this.MessageChannel = MessageChannel;
    this.sent = [];
  }
  addEventListener(type, fn) {
    if (type === 'message') this.listeners.add(fn);
    else (this.handlers[type] = this.handlers[type] || new Set()).add(fn);
  }
  removeEventListener(type, fn) {
    if (type === 'message') this.listeners.delete(fn);
    else if (this.handlers[type]) this.handlers[type].delete(fn);
  }
  listenerCount(type) { return this.handlers[type] ? this.handlers[type].size : 0; }
  dispatch(type, event) { for (const fn of Array.from(this.handlers[type] || [])) fn(event); }
  deliver(data, origin, source, ports) {
    const event = { data: structuredClone(data), origin, source, ports: ports || [] };
    setImmediate(() => { for (const fn of Array.from(this.listeners)) fn(event); });
  }
}

/** Puts appWin in an iframe of hostWin. Returns the host's view of the iframe ({ contentWindow }). */
function frame(hostWin, appWin) {
  const hostAsSeenByApp = {
    postMessage(data, targetOrigin, transfer) {
      appWin.sent.push({ data, targetOrigin });
      if (targetOrigin !== '*' && targetOrigin !== hostWin.origin) return; // a browser drops it
      hostWin.deliver(data, appWin.origin, appAsSeenByHost, transfer);
    }
  };
  const appAsSeenByHost = {
    postMessage(data, targetOrigin, transfer) {
      appWin.received.push({ data, targetOrigin });
      // An opaque origin matches no target origin: only "*" reaches it.
      if (targetOrigin !== '*' && (appWin.origin === 'null' || targetOrigin !== appWin.origin)) return;
      appWin.deliver(data, hostWin.origin, hostAsSeenByApp, transfer);
    }
  };
  appWin.parent = hostAsSeenByApp;
  return { contentWindow: appAsSeenByHost };
}

function setup(t, options) {
  options = options || {};
  const hostWin = new FakeWindow(options.hostOrigin || HOST_ORIGIN);
  const appWin = new FakeWindow(options.appOrigin || APP_ORIGIN);
  const iframe = frame(hostWin, appWin);
  const events = [];
  const bridge = RanteHost.createBridge(Object.assign({
    window: hostWin,
    frame: iframe,
    appOrigin: options.appOrigin || APP_ORIGIN,
    app: APP,
    permissions: ['user.read', 'tenant.read'],
    host: { name: 'portal', version: '2026.11' },
    handlers: {
      'context.get': () => ({
        locale: 'en-GB',
        user: { id: 'u-1', displayName: 'Ada Lovelace', email: 'ada@example.com' },
        tenant: { id: 't-1', name: 'Contoso Ltd' }
      })
    },
    onEvent: (type, detail) => events.push({ type, detail })
  }, options.bridge));
  const sdk = Rante.create(appWin);
  t.after(() => {
    sdk.disconnect();
    bridge.dispose();
  });
  return { hostWin, appWin, bridge, sdk, events };
}

test('connects, hands over the granted permissions and says ready', async (t) => {
  const { sdk, events } = setup(t);
  const info = await sdk.init();
  assert.equal(info.host.name, 'portal');
  assert.deepEqual(info.app, APP);
  assert.deepEqual(info.permissions, ['user.read', 'tenant.read']);
  assert.ok(info.capabilities.includes('context.get'));
  assert.ok(!info.capabilities.includes('auth.getToken'));
  assert.equal(sdk.isConnected(), true);
  assert.equal(sdk.hasPermission('user.read'), true);
  assert.equal(sdk.hasPermission('auth.token'), false);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(events.some((e) => e.type === 'connected'));
  assert.ok(events.some((e) => e.type === 'ready'));
});

test('init returns the same promise when called twice', async (t) => {
  const { sdk } = setup(t);
  const a = sdk.init();
  const b = sdk.init();
  assert.equal(a, b);
  await a;
});

test('never posts to "*": hello goes only to the allowed host origins', async (t) => {
  const { sdk, appWin } = setup(t);
  await sdk.init();
  assert.ok(appWin.sent.length > 0);
  for (const m of appWin.sent) assert.equal(m.targetOrigin, HOST_ORIGIN);
});

test('reads the user and tenant, filtered by the granted permissions', async (t) => {
  const { sdk } = setup(t);
  await sdk.init();
  const ctx = await sdk.getContext();
  assert.equal(ctx.locale, 'en-GB');
  assert.deepEqual(ctx.user, { id: 'u-1', displayName: 'Ada Lovelace' }); // no user.email permission: no email
  assert.deepEqual(await sdk.getTenant(), { id: 't-1', name: 'Contoso Ltd' });
  assert.deepEqual(await sdk.getUser(), { id: 'u-1', displayName: 'Ada Lovelace' });
});

test('the email needs user.email; the tenant needs tenant.read', async (t) => {
  const { sdk } = setup(t, { bridge: { permissions: ['user.read', 'user.email'] } });
  await sdk.init();
  const ctx = await sdk.getContext();
  assert.equal(ctx.user.email, 'ada@example.com');
  assert.equal(ctx.tenant, undefined);
  await assert.rejects(sdk.getTenant(), { code: 'permission_denied' });
});

test('the host refuses what was not granted, even when the app skips the SDK check', async (t) => {
  const { sdk, events } = setup(t, {
    bridge: { handlers: { 'auth.getToken': () => ({ token: 'should-not-leak', expiresOn: Date.now() + 3600000 }) } }
  });
  await sdk.init();
  await assert.rejects(sdk.getAccessToken(), { code: 'permission_denied' }); // the SDK's own check
  await assert.rejects(sdk.request('auth.getToken', {}), { code: 'permission_denied' }); // the host's check
  assert.ok(events.some((e) => e.type === 'rejected' && e.detail.method === 'auth.getToken'));
});

test('access tokens are returned and cached until close to expiry', async (t) => {
  let calls = 0;
  const { sdk } = setup(t, {
    bridge: {
      permissions: ['auth.token'],
      handlers: { 'auth.getToken': () => { calls++; return { token: `jwt-${calls}`, expiresOn: Date.now() + 3600000, extra: 'dropped' }; } }
    }
  });
  await sdk.init();
  const first = await sdk.getAccessToken();
  assert.equal(first.token, 'jwt-1');
  assert.deepEqual(Object.keys(first).sort(), ['expiresOn', 'token']);
  assert.equal((await sdk.getAccessToken()).token, 'jwt-1');
  assert.equal((await sdk.getAccessToken({ forceRefresh: true })).token, 'jwt-2');
  assert.equal(calls, 2);
});

test('notifications, navigation, resize and title reach the host', async (t) => {
  const shown = [];
  const opened = [];
  const { sdk, events } = setup(t, {
    bridge: {
      permissions: ['notifications', 'navigation'],
      handlers: {
        'notifications.show': (p) => { shown.push(p); },
        'navigation.open': (p) => { opened.push(p); }
      }
    }
  });
  await sdk.init();
  await sdk.notify('Saved', { kind: 'success' });
  await sdk.openUrl('https://contoso.example/help');
  await sdk.resize(640);
  await sdk.setTitle('Expenses');
  assert.deepEqual(shown, [{ message: 'Saved', kind: 'success' }]);
  assert.deepEqual(opened, [{ url: 'https://contoso.example/help', target: 'blank' }]);
  assert.ok(events.some((e) => e.type === 'resize' && e.detail.height === 640));
  assert.ok(events.some((e) => e.type === 'title' && e.detail.title === 'Expenses'));
  await assert.rejects(sdk.openUrl('javascript:alert(1)'), { code: 'invalid_request' });
  await assert.rejects(sdk.notify(''), { code: 'invalid_request' });
  await assert.rejects(sdk.request('notifications.show', { message: 'x', kind: 'shout' }), { code: 'invalid_request' });
});

test('unknown methods are not supported; malformed method names never leave the app', async (t) => {
  const { sdk } = setup(t);
  await sdk.init();
  await assert.rejects(sdk.request('files.delete', {}), { code: 'not_supported' });
  await assert.rejects(sdk.request('../../x', {}), { code: 'invalid_request' });
});

test('host errors keep known codes and hide internal messages', async (t) => {
  const { sdk } = setup(t, {
    bridge: {
      permissions: ['auth.token', 'notifications'],
      handlers: {
        'auth.getToken': () => { const e = new Error('Sign-in needed'); e.code = 'unavailable'; throw e; },
        'notifications.show': () => { throw new Error('SQL timeout at db-7 (internal)'); }
      }
    }
  });
  await sdk.init();
  await assert.rejects(sdk.getAccessToken(), { code: 'unavailable', message: 'Sign-in needed' });
  await assert.rejects(sdk.notify('hi'), (err) => err.code === 'host_error' && !/db-7/.test(err.message));
});

test('theme and context events reach the app', async (t) => {
  const { sdk, bridge } = setup(t);
  await sdk.init();
  const seen = [];
  const unsubscribe = sdk.on('theme.changed', (e) => seen.push(e.theme));
  sdk.on('context.changed', () => seen.push('context'));
  bridge.setTheme('dark');
  bridge.notifyContextChanged();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seen, ['dark', 'context']);
  assert.equal(sdk.getHostInfo().theme, 'dark');
  unsubscribe();
  bridge.setTheme('light');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seen, ['dark', 'context']);
});

test('the SDK ignores connect messages from other origins or windows', async (t) => {
  const hostWin = new FakeWindow('https://evil.example');
  const appWin = new FakeWindow(APP_ORIGIN);
  frame(hostWin, appWin);
  // A hostile parent answers every hello with a connect message.
  hostWin.addEventListener('message', (event) => {
    const channel = new MessageChannel();
    channel.port1.close();
    event.source.postMessage({ rante: 1, type: 'connect', nonce: event.data.nonce }, '*', [channel.port2]);
  });
  const sdk = Rante.create(appWin);
  t.after(() => sdk.disconnect());
  // The hello is addressed to portal.rante.com only, so the hostile parent never even receives it.
  await assert.rejects(sdk.init({ timeoutMs: 300 }), { code: 'timeout' });
  assert.equal(appWin.sent.every((m) => m.targetOrigin === HOST_ORIGIN), true);

  // Even a connect pushed unasked (wrong nonce, wrong origin) is ignored.
  const sdk2 = Rante.create(appWin);
  t.after(() => sdk2.disconnect());
  const pending = sdk2.init({ timeoutMs: 300 });
  const channel = new MessageChannel();
  t.after(() => channel.port1.close());
  appWin.deliver({ rante: 1, type: 'connect', nonce: 'guess' }, 'https://evil.example', appWin.parent, [channel.port2]);
  appWin.deliver({ rante: 1, type: 'connect', nonce: 'guess' }, HOST_ORIGIN, {}, [channel.port2]);
  await assert.rejects(pending, { code: 'timeout' });
});

test('the host ignores hello messages from other frames, other origins or another app', async (t) => {
  const { sdk, bridge, appWin, hostWin, events } = setup(t);
  // Another iframe on the same host page, with a different origin.
  const intruder = new FakeWindow('https://other-app.gallerycdn.rante.com');
  frame(hostWin, intruder);
  const sdkIntruder = Rante.create(intruder);
  t.after(() => sdkIntruder.disconnect());
  await assert.rejects(sdkIntruder.init({ timeoutMs: 300 }), { code: 'timeout' });
  assert.equal(bridge.isConnected(), false);

  await assert.rejects(Rante.create(appWin).init({ appId: '00000000-1111-2222-3333-444444444444', timeoutMs: 300 }), { code: 'timeout' });
  assert.ok(events.some((e) => e.type === 'rejected' && e.detail.reason === 'app_mismatch'));
  await sdk.init({ appId: APP.id.toUpperCase() });
  assert.equal(bridge.isConnected(), true);
});

test('rate limits a flood of requests', async (t) => {
  let now = 1000;
  const { sdk } = setup(t, { bridge: { maxRequestsPerSecond: 5, now: () => now } });
  await sdk.init(); // init sends frame.ready: request 1 of this second
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => sdk.getContext()));
  const limited = results.filter((r) => r.status === 'rejected' && r.reason.code === 'rate_limited');
  assert.equal(limited.length, 4);
  now += 1000;
  await sdk.getContext();
});

test('init fails fast outside an iframe, and validates hostOrigins', async () => {
  const lonely = new FakeWindow(APP_ORIGIN);
  await assert.rejects(Rante.create(lonely).init(), { code: 'not_in_host' });
  const appWin = new FakeWindow(APP_ORIGIN);
  frame(new FakeWindow(HOST_ORIGIN), appWin);
  await assert.rejects(Rante.create(appWin).init({ hostOrigins: ['*'] }), { code: 'invalid_request' });
  await assert.rejects(Rante.create(appWin).init({ hostOrigins: ['http://portal.rante.com'] }), { code: 'invalid_request' });
  await assert.rejects(Rante.create(appWin).init({ hostOrigins: [] }), { code: 'invalid_request' });
});

test('calls before init are refused', async () => {
  const appWin = new FakeWindow(APP_ORIGIN);
  const sdk = Rante.create(appWin);
  await assert.rejects(sdk.getContext(), { code: 'not_connected' });
  await assert.rejects(sdk.getUser(), { code: 'not_connected' });
});

test('a new page load replaces the previous connection', async (t) => {
  const { appWin, bridge } = setup(t);
  const first = Rante.create(appWin);
  t.after(() => first.disconnect());
  await first.init();
  const second = Rante.create(appWin);
  t.after(() => second.disconnect());
  await second.init();
  assert.equal(bridge.isConnected(), true);
  await second.getContext();
  await assert.rejects(first.request('context.get', {}, { timeoutMs: 200 }), { code: 'timeout' });
});

test('the module export works without a browser window', async () => {
  assert.equal(typeof Rante.version, 'string');
  assert.equal(Rante.PROTOCOL_VERSION, 1);
  await assert.rejects(Rante.init(), { code: 'not_in_host' });
  assert.equal(Rante.isConnected(), false);
});

test('frameAttributes: bundle apps get no allow-same-origin', () => {
  const bundle = RanteHost.frameAttributes({ hosting: 'bundle', permissions: ['clipboard.write'] });
  assert.ok(!bundle.sandbox.split(' ').includes('allow-same-origin'));
  assert.ok(bundle.sandbox.split(' ').includes('allow-scripts'));
  assert.equal(bundle.allow, 'clipboard-write');
  const external = RanteHost.frameAttributes({ hosting: 'external' });
  assert.ok(external.sandbox.split(' ').includes('allow-same-origin'));
  assert.equal(external.allow, '');
  assert.ok(!external.sandbox.includes('allow-top-navigation'));
});

test('createBridge validates its options', () => {
  const win = new FakeWindow(HOST_ORIGIN);
  const base = { window: win, frame: { contentWindow: {} }, app: APP, permissions: [] };
  assert.throws(() => RanteHost.createBridge(Object.assign({}, base, { appOrigin: '*' })), TypeError);
  assert.throws(() => RanteHost.createBridge(Object.assign({}, base, { appOrigin: 'https://app.example.com/path' })), TypeError);
  assert.throws(() => RanteHost.createBridge(Object.assign({}, base, { appOrigin: 'http://localhost:5173' })), TypeError);
  const dev = RanteHost.createBridge(Object.assign({}, base, { appOrigin: 'http://localhost:5173', allowDevelopmentOrigin: true }));
  dev.dispose();
});

// Bundle apps (0.2.0). The Rante Gallery serves a bundle's files with a CSP sandbox and no allow-same-origin, so the
// app's document has an opaque origin: its hello arrives with origin "null", and only "*" reaches it.

const BUNDLE_TOKEN = 'ft1.eyJhcHAiOiIzZjJiIn0.c2lnbmF0dXJl-_';
const BUNDLE_SRC = `${APP_ORIGIN}/1.0.0/index.html?rante_frame=${BUNDLE_TOKEN}`;

function setupBundle(t, options) {
  options = options || {};
  const hostWin = new FakeWindow(HOST_ORIGIN);
  const search = options.search === undefined ? `?rante_frame=${BUNDLE_TOKEN}` : options.search;
  const appWin = new FakeWindow(options.appWindowOrigin || 'null', { search, locationOrigin: APP_ORIGIN });
  const iframe = frame(hostWin, appWin);
  const events = [];
  const bridge = RanteHost.createBundleBridge(Object.assign({
    window: hostWin,
    frame: iframe,
    src: BUNDLE_SRC,
    frameToken: BUNDLE_TOKEN,
    app: APP,
    permissions: ['user.read', 'tenant.read'],
    host: { name: 'portal', version: '1.0.0' },
    handlers: {
      'context.get': () => ({ user: { id: 'u-1', displayName: 'Ada Lovelace' }, tenant: { id: 't-1', name: 'Contoso Ltd' } })
    },
    onEvent: (type, detail) => events.push({ type, detail })
  }, options.bridge));
  const sdk = Rante.create(appWin);
  t.after(() => {
    sdk.disconnect();
    bridge.dispose();
  });
  return { hostWin, appWin, bridge, sdk, events };
}

test('readFrameToken reads rante_frame from the page address', () => {
  const read = Rante.internals.readFrameToken;
  assert.equal(read('?rante_frame=abc'), 'abc');
  assert.equal(read('?x=1&rante_frame=a%2Bb.c-d_e'), 'a+b.c-d_e');
  assert.equal(read('?rante_frame=first&rante_frame=second'), 'first');
  assert.equal(read('?rante_frame='), undefined);
  assert.equal(read('?other=1'), undefined);
  assert.equal(read(''), undefined);
  assert.equal(read(undefined), undefined);
});

test('the hello carries the frame token read when the SDK loaded, and still goes only to the host origins', async (t) => {
  const { sdk, appWin, bridge } = setupBundle(t);
  // App code rewrites its address after the SDK loaded (history.replaceState): the token read at load still counts.
  appWin.location.search = '';
  await sdk.init();
  assert.equal(bridge.isConnected(), true);
  assert.ok(appWin.sent.length > 0);
  for (const m of appWin.sent) {
    assert.equal(m.targetOrigin, HOST_ORIGIN);
    assert.equal(m.data.frame, BUNDLE_TOKEN);
  }
});

test('without ?rante_frame= the hello has no frame field, and an external app still gets connect on its origin', async (t) => {
  const { sdk, appWin } = setup(t);
  await sdk.init();
  for (const m of appWin.sent) assert.ok(!Object.prototype.hasOwnProperty.call(m.data, 'frame'));
  const connects = appWin.received.filter((m) => m.data.type === 'connect');
  assert.ok(connects.length > 0);
  for (const m of connects) assert.equal(m.targetOrigin, APP_ORIGIN);
});

test('bundle: connects from an opaque origin, with connect posted to the frame with "*"', async (t) => {
  const { sdk, appWin, events } = setupBundle(t);
  const info = await sdk.init({ appId: APP.id });
  assert.deepEqual(info.app, APP);
  assert.deepEqual(info.permissions, ['user.read', 'tenant.read']);
  const connects = appWin.received.filter((m) => m.data.type === 'connect');
  assert.ok(connects.length > 0);
  for (const m of connects) assert.equal(m.targetOrigin, '*');
  assert.deepEqual(await sdk.getTenant(), { id: 't-1', name: 'Contoso Ltd' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(events.some((e) => e.type === 'connected'));
  assert.ok(events.some((e) => e.type === 'ready'));
});

test('bundle: a hello without this frame load\'s token is refused', async (t) => {
  for (const search of ['', '?rante_frame=another-token', `?rante_frame=${BUNDLE_TOKEN}x`]) {
    const { sdk, bridge, events } = setupBundle(t, { search });
    await assert.rejects(sdk.init({ timeoutMs: 300 }), { code: 'timeout' });
    assert.equal(bridge.isConnected(), false, search);
    assert.ok(events.some((e) => e.type === 'rejected' && e.detail.reason === 'frame_token'), search);
    assert.ok(events.every((e) => !JSON.stringify(e.detail).includes(BUNDLE_TOKEN)), 'events never carry the token');
  }
});

test('bundle: the host refuses a hello from a non-opaque origin, from another frame, or for another app', async (t) => {
  // The frame's document is not sandboxed (origin is the gallery origin itself): not what the gallery serves.
  const notOpaque = setupBundle(t, { appWindowOrigin: APP_ORIGIN });
  await assert.rejects(notOpaque.sdk.init({ timeoutMs: 300 }), { code: 'timeout' });
  assert.equal(notOpaque.bridge.isConnected(), false);

  // Another sandboxed frame on the same host page that knows the token: event.source is not our iframe.
  const { hostWin, bridge, appWin, events } = setupBundle(t);
  const intruder = new FakeWindow('null', { search: `?rante_frame=${BUNDLE_TOKEN}` });
  frame(hostWin, intruder);
  const sdkIntruder = Rante.create(intruder);
  t.after(() => sdkIntruder.disconnect());
  await assert.rejects(sdkIntruder.init({ timeoutMs: 300 }), { code: 'timeout' });
  assert.equal(bridge.isConnected(), false);

  // Our frame, the right token, but a hello for another app.
  const other = Rante.create(appWin);
  t.after(() => other.disconnect());
  await assert.rejects(other.init({ appId: '00000000-1111-2222-3333-444444444444', timeoutMs: 300 }), { code: 'timeout' });
  assert.ok(events.some((e) => e.type === 'rejected' && e.detail.reason === 'app_mismatch'));
  assert.equal(bridge.isConnected(), false);
});

test('bundle: another page of the same bundle with the same token replaces the connection', async (t) => {
  const { appWin, bridge } = setupBundle(t);
  const first = Rante.create(appWin);
  t.after(() => first.disconnect());
  await first.init();
  const second = Rante.create(appWin);
  t.after(() => second.disconnect());
  await second.init();
  assert.equal(bridge.isConnected(), true);
  await second.getContext();
  await assert.rejects(first.request('context.get', {}, { timeoutMs: 200 }), { code: 'timeout' });
});

test('galleryOrigin computes the origin from the AppId alone', () => {
  assert.equal(RanteHost.galleryOrigin(APP.id), APP_ORIGIN);
  assert.equal(RanteHost.galleryOrigin(APP.id.toUpperCase()), APP_ORIGIN);
  assert.equal(RanteHost.GALLERY_HOST_SUFFIX, 'gallerycdn.rante.com');
  for (const bad of ['3f2b8c1e7d4a4e9ba6c51d2e3f4a5b6c', `{${APP.id}}`, 'app', '', null, undefined, 42]) {
    assert.equal(RanteHost.galleryOrigin(bad), null, String(bad));
  }
});

test('bundleFrameTarget accepts only the gallery address for this AppId, version and token', () => {
  const base = { appId: APP.id, version: '1.0.0', frameUrl: BUNDLE_SRC, frameToken: BUNDLE_TOKEN };
  const check = (changes) => RanteHost.bundleFrameTarget(Object.assign({}, base, changes));
  assert.deepEqual(check({}), { src: BUNDLE_SRC, appOrigin: APP_ORIGIN, frameToken: BUNDLE_TOKEN });
  assert.equal(check({ appId: APP.id.toUpperCase() }).appOrigin, APP_ORIGIN);
  assert.equal(check({ entryOrigin: APP_ORIGIN }).src, BUNDLE_SRC);
  assert.equal(check({ version: '1.0.0+build.5', frameUrl: `${APP_ORIGIN}/1.0.0+build.5/app/index.html?rante_frame=${BUNDLE_TOKEN}` }).appOrigin, APP_ORIGIN);

  const q = `?rante_frame=${BUNDLE_TOKEN}`;
  const problems = [
    [{ entryOrigin: 'https://other.example' }, 'frame_origin'],
    [{ frameUrl: `https://00000000111122223333444444444444.gallerycdn.rante.com/1.0.0/index.html${q}` }, 'frame_origin'],
    [{ frameUrl: `https://evil.example/1.0.0/index.html${q}` }, 'frame_origin'],
    [{ frameUrl: `${APP_ORIGIN}:8443/1.0.0/index.html${q}` }, 'frame_origin'],
    [{ appId: '3f2b8c1e7d4a4e9ba6c51d2e3f4a5b6c' }, 'frame_origin'],
    [{ appId: undefined }, 'frame_origin'],
    [{ frameUrl: BUNDLE_SRC.replace('https:', 'http:') }, 'frame_url'],
    [{ frameUrl: BUNDLE_SRC.replace('https://', 'https://user:pw@') }, 'frame_url'],
    [{ frameUrl: 'not a url' }, 'frame_url'],
    [{ frameUrl: undefined }, 'frame_url'],
    [{ version: '.', frameUrl: `${APP_ORIGIN}/./index.html${q}` }, 'frame_url'],
    [{ version: '..' }, 'frame_url'],
    [{ version: '' }, 'frame_url'],
    [{ version: 'a'.repeat(65) }, 'frame_url'],
    [{ version: '1.0.0/x' }, 'frame_url'],
    [{ version: '1.0.1' }, 'frame_url'],
    [{ frameUrl: `${APP_ORIGIN}/1.0.0${q}` }, 'frame_url'],
    [{ frameUrl: `${APP_ORIGIN}/1.0.0x/index.html${q}` }, 'frame_url'],
    [{ frameUrl: `${APP_ORIGIN}/1.0.0/../2.0.0/index.html${q}` }, 'frame_url'],
    [{ frameUrl: `${APP_ORIGIN}/1.0.0/index.html` }, 'frame_token'],
    [{ frameUrl: `${BUNDLE_SRC}&x=1` }, 'frame_token'],
    [{ frameUrl: `${BUNDLE_SRC}&rante_frame=${BUNDLE_TOKEN}` }, 'frame_token'],
    [{ frameUrl: `${APP_ORIGIN}/1.0.0/index.html?frame=${BUNDLE_TOKEN}` }, 'frame_token'],
    [{ frameToken: 'another-token' }, 'frame_token'],
    [{ frameToken: '' }, 'frame_token']
  ];
  for (const [changes, problem] of problems) {
    assert.deepEqual(check(changes), { problem }, JSON.stringify(changes));
  }
});

test('createBundleBridge validates its options', () => {
  const win = new FakeWindow(HOST_ORIGIN);
  const base = { window: win, frame: { contentWindow: {} }, app: APP, permissions: [], src: BUNDLE_SRC, frameToken: BUNDLE_TOKEN };
  const make = (changes) => RanteHost.createBundleBridge(Object.assign({}, base, changes));
  assert.throws(() => RanteHost.createBundleBridge(), TypeError);
  assert.throws(() => make({ window: undefined }), TypeError);
  assert.throws(() => make({ frame: undefined }), TypeError);
  assert.throws(() => make({ frameToken: undefined }), TypeError);
  assert.throws(() => make({ frameToken: 'another-token' }), TypeError);
  assert.throws(() => make({ app: { id: 'app', version: '1.0.0' } }), TypeError);
  assert.throws(() => make({ app: { id: APP.id, version: '2.0.0' } }), TypeError);
  assert.throws(() => make({ src: `https://evil.example/1.0.0/index.html?rante_frame=${BUNDLE_TOKEN}` }), TypeError);
  make({}).dispose();
});

test('frameAttributes: bundle frames get the gallery sandbox and no referrer; external frames are unchanged', () => {
  const bundle = RanteHost.frameAttributes({ hosting: 'bundle', permissions: ['clipboard.write'] });
  assert.equal(bundle.sandbox, 'allow-scripts allow-forms allow-popups allow-modals allow-downloads');
  assert.equal(bundle.referrerpolicy, 'no-referrer');
  assert.equal(bundle.allow, 'clipboard-write');
  assert.equal(RanteHost.frameAttributes({ hosting: 'bundle' }).allow, '');
  const external = RanteHost.frameAttributes({ hosting: 'external', permissions: ['clipboard.write'] });
  assert.equal(external.sandbox, 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads');
  assert.equal(external.referrerpolicy, 'strict-origin');
  assert.equal(external.allow, 'clipboard-write');
});

// Data permissions (0.3.0): Rante Graph through the host (graph.request) and the app's own storage (appdata.*).

test('graph: requests reach the host as the app sent them, and every Rante Graph status is a result', async (t) => {
  const seen = [];
  const { sdk } = setup(t, {
    bridge: {
      permissions: ['graph:me.read', 'graph:users.read', 'graph:drive.read', 'graph:drive.write'],
      handlers: {
        'graph.request': (params, ctx) => {
          seen.push({ params, app: ctx.app.id });
          if (params.path === '/users/missing') return { status: 404, body: { error: { code: 'not_found' } } };
          return { status: 200, body: { path: params.path }, internal: 'dropped' };
        }
      }
    }
  });
  await sdk.init();
  assert.equal(sdk.supports('graph.request'), true);
  assert.deepEqual(await sdk.graph.get('/me'), { status: 200, ok: true, body: { path: '/me' } });
  assert.deepEqual(await sdk.graph.get('/users/missing', { query: { $select: 'displayName', $top: 5, count: true } }),
    { status: 404, ok: false, body: { error: { code: 'not_found' } } });
  await sdk.graph.post('/drive/items', { name: 'a', when: new Date(0) });
  await sdk.graph.patch('/drive/items/1', { name: 'b' });
  await sdk.graph.put('/drive/items/1', { name: 'c' });
  await sdk.graph.delete('/drive/items/1');
  assert.deepEqual(seen.map((s) => s.params), [
    { method: 'GET', path: '/me' },
    { method: 'GET', path: '/users/missing', query: { $select: 'displayName', $top: 5, count: true } },
    { method: 'POST', path: '/drive/items', body: { name: 'a', when: '1970-01-01T00:00:00.000Z' } },
    { method: 'PATCH', path: '/drive/items/1', body: { name: 'b' } },
    { method: 'PUT', path: '/drive/items/1', body: { name: 'c' } },
    { method: 'DELETE', path: '/drive/items/1' }
  ]);
  assert.equal(seen[0].app, APP.id);
});

test('graph: the permission follows the route and the method, in the SDK and in the host', async (t) => {
  const { sdk, events } = setup(t, {
    bridge: { permissions: ['graph:me.read', 'graph:drive.read'], handlers: { 'graph.request': () => ({ status: 200 }) } }
  });
  await sdk.init();
  await sdk.graph.get('/drive/root/children');
  await sdk.graph.get('/storage-accounts');
  await assert.rejects(sdk.graph.post('/drive/items', {}), { code: 'permission_denied' }); // the SDK's check
  await assert.rejects(sdk.request('graph.request', { method: 'POST', path: '/drive/items', body: {} }), { code: 'permission_denied' });
  await assert.rejects(sdk.graph.get('/users'), { code: 'permission_denied' });
  await assert.rejects(sdk.request('graph.request', { method: 'GET', path: '/users' }), { code: 'permission_denied' });
  // A person's departments need graph:departments.read, not graph:me.read or graph:users.read.
  await assert.rejects(sdk.graph.get('/me/departments'), { code: 'permission_denied' });
  await assert.rejects(sdk.request('graph.request', { method: 'GET', path: '/users/u-1/departments' }), { code: 'permission_denied' });
  assert.ok(events.some((e) => e.type === 'rejected' && e.detail.method === 'graph.request'));
  // A route apps cannot call still goes to the host, which answers not_supported.
  await assert.rejects(sdk.graph.get('/roles'), { code: 'not_supported' });
  await assert.rejects(sdk.graph.get('/legal-entities'), { code: 'not_supported' });

  const { graphScope } = Rante.internals;
  assert.equal(graphScope('GET', '/legalEntities'), 'graph:legalentities.read');
  assert.equal(graphScope('GET', '/me/departments'), 'graph:departments.read');
  assert.equal(graphScope('GET', '/users/u-1/departments'), 'graph:departments.read');
  assert.equal(graphScope('GET', '/users/u-1'), 'graph:users.read');
  assert.equal(graphScope('DELETE', '/storage-accounts/a/items/1'), 'graph:drive.write');
  assert.equal(graphScope('GET', '/legal-entities'), null);
  assert.equal(RanteHost.internals.graphScope('GET', '/users/u-1/departments'), 'graph:departments.read');
  assert.deepEqual(Rante.internals.GRAPH_ROUTES, RanteHost.GRAPH_ROUTES);
});

test('graph: bad paths and params are refused by the SDK and by the host', async (t) => {
  const { sdk } = setup(t, {
    bridge: {
      permissions: ['graph:me.read', 'graph:drive.read', 'graph:drive.write'],
      handlers: { 'graph.request': () => ({ status: 200 }) },
      maxRequestsPerSecond: 1000
    }
  });
  await sdk.init();
  const bad = ['me', '/', '/me/', '//me', '/me/../users', '/drive/./x', '/drive/.', '/drive/%2e%2e/x', '/drive/a%2Fb',
    '/drive/a%5cb', '/drive/a\\b', '/me#x', '/me?x=1', '/me x', 'https://graph.rante.com/v1.0/me', '/' + 'a'.repeat(2048),
    '/me\u00e9'];
  for (const path of bad) {
    await assert.rejects(sdk.graph.get(path), { code: 'invalid_request' }, path);
    await assert.rejects(sdk.request('graph.request', { method: 'GET', path }), { code: 'invalid_request' }, path);
  }
  await assert.rejects(sdk.graph.post('/drive/items', { big: 'x'.repeat(262144) }), { code: 'invalid_request' });
  await assert.rejects(sdk.graph.post('/drive/items', () => 1), { code: 'invalid_request' });
  await assert.rejects(sdk.graph.get('/me', { query: { a: undefined } }), { code: 'invalid_request' });
  await assert.rejects(sdk.graph.get('/me', 'x'), { code: 'invalid_request' });
  const file = () => ({ name: 'a.txt', type: 'text/plain', data: new ArrayBuffer(1) });
  const refused = [
    { method: 'GET', path: '/me', body: {} }, // a JSON body only with POST, PATCH or PUT
    { method: 'DELETE', path: '/drive/items/1', body: {} },
    { method: 'PUT', path: '/drive/items/1', file: file() }, // a file only with POST
    { method: 'POST', path: '/drive/items', body: {}, file: file() }, // never both
    { method: 'POST', path: '/drive/items', file: Object.assign(file(), { name: 'a/b.txt' }) },
    { method: 'POST', path: '/drive/items', file: Object.assign(file(), { data: 'not bytes' }) },
    { method: 'HEAD', path: '/me' },
    { method: 'GET', path: '/me', query: { $top: {} } },
    { method: 'POST', path: '/drive/items', body: { big: 'x'.repeat(262144) } }
  ];
  for (const params of refused) {
    await assert.rejects(sdk.request('graph.request', params), { code: 'invalid_request' }, `${params.method} ${params.path}`);
  }
});

test('graph: without a graph.request handler the reference host answers that it has no Rante backend', async (t) => {
  const { sdk } = setup(t, { bridge: { permissions: ['graph:me.read'] } });
  await sdk.init();
  assert.equal(sdk.supports('graph.request'), false);
  await assert.rejects(sdk.graph.get('/me'), (err) => err.code === 'not_supported' && /no Rante backend/.test(err.message));
});

test('graph: upload and download move bytes, and the caller keeps its own buffer', async (t) => {
  let uploaded;
  const { sdk } = setup(t, {
    bridge: {
      permissions: ['graph:drive.read', 'graph:drive.write'],
      handlers: {
        'graph.request': (params) => {
          if (params.method === 'POST') {
            uploaded = { name: params.file.name, type: params.file.type, bytes: Array.from(new Uint8Array(params.file.data)) };
            return { status: 201, body: { id: 'f-1' } };
          }
          return { status: 200, file: { name: 'report.csv', type: 'text/csv', data: new Uint8Array([97, 44, 98]).buffer } };
        }
      }
    }
  });
  await sdk.init();
  const view = new Uint8Array([1, 2, 3]);
  assert.deepEqual(await sdk.graph.upload('/drive/root/children', view, { name: 'data.bin' }),
    { status: 201, ok: true, body: { id: 'f-1' } });
  assert.deepEqual(uploaded, { name: 'data.bin', type: 'application/octet-stream', bytes: [1, 2, 3] });
  assert.equal(view.byteLength, 3);
  const buffer = new Uint8Array([4, 5]).buffer;
  await sdk.graph.upload('/drive/root/children', buffer, { name: 'b.txt', type: 'text/plain' });
  assert.equal(buffer.byteLength, 2);
  assert.deepEqual(uploaded, { name: 'b.txt', type: 'text/plain', bytes: [4, 5] });
  await sdk.graph.upload('/drive/root/children', new Blob(['hi'], { type: 'text/plain' }), { name: 'hi.txt' });
  assert.deepEqual(uploaded, { name: 'hi.txt', type: 'text/plain', bytes: [104, 105] });
  const download = await sdk.graph.download('/drive/items/1/content');
  assert.equal(download.status, 200);
  assert.deepEqual([download.file.name, download.file.type], ['report.csv', 'text/csv']);
  assert.deepEqual(Array.from(new Uint8Array(download.file.data)), [97, 44, 98]);

  await assert.rejects(sdk.graph.upload('/drive/root/children', 'text', { name: 'a.txt' }), { code: 'invalid_request' });
  await assert.rejects(sdk.graph.upload('/drive/root/children', new Uint8Array(1)), { code: 'invalid_request' }); // no name
  await assert.rejects(sdk.graph.upload('/drive/root/children', new Uint8Array(1), { name: '../a' }), { code: 'invalid_request' });
  const huge = { name: 'big.bin', type: '', size: 20971521, arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)) };
  await assert.rejects(sdk.graph.upload('/drive/root/children', huge), { code: 'invalid_request' });
});

function setupData(t, options) {
  options = options || {};
  const store = RanteHost.createMemoryAppData(options.store);
  const ctx = setup(t, {
    bridge: Object.assign({ permissions: ['appdata.user', 'appdata.tenant'], handlers: store.handlers, maxRequestsPerSecond: 1000 },
      options.bridge)
  });
  return Object.assign(ctx, { store });
}

test('data: set, get, getMany, list and delete, with etags', async (t) => {
  const { sdk } = setupData(t);
  await sdk.init();
  assert.equal(sdk.supports('appdata.set'), true);
  assert.equal(await sdk.data.get('user', 'settings'), null);
  const first = await sdk.data.set('user', 'settings', { compact: true, at: new Date(0) });
  assert.match(first.etag, /^[A-Za-z0-9_-]{11}$/);
  assert.ok(!Number.isNaN(Date.parse(first.updatedAt)));
  assert.deepEqual(await sdk.data.get('user', 'settings'),
    { key: 'settings', value: { compact: true, at: '1970-01-01T00:00:00.000Z' }, etag: first.etag, updatedAt: first.updatedAt });
  assert.equal(await sdk.data.get('tenant', 'settings'), null); // the scopes are separate

  const second = await sdk.data.set('user', 'settings', { compact: false }, { ifMatch: first.etag });
  assert.notEqual(second.etag, first.etag);
  await assert.rejects(sdk.data.set('user', 'settings', {}, { ifMatch: first.etag }), { code: 'conflict' });
  await assert.rejects(sdk.data.set('user', 'settings', {}, { ifNoneMatch: '*' }), { code: 'conflict' });
  await assert.rejects(sdk.data.delete('user', 'settings', { ifMatch: first.etag }), { code: 'conflict' });
  await assert.rejects(sdk.data.set('user', 'new', 1, { ifMatch: first.etag }), { code: 'conflict' }); // no value yet

  await sdk.data.set('user', 'notes/1', 'a', { ifNoneMatch: '*' });
  await sdk.data.set('user', 'notes/2', ['b']);
  assert.deepEqual((await sdk.data.getMany('user', ['notes/2', 'missing', 'notes/1'])).map((i) => [i.key, i.value]),
    [['notes/2', ['b']], ['notes/1', 'a']]);
  const page = await sdk.data.list('user', { prefix: 'notes/' });
  assert.deepEqual(page.items.map((e) => [e.key, e.bytes]), [['notes/1', 3], ['notes/2', 5]]);
  assert.equal(page.cursor, null);

  await sdk.data.delete('user', 'settings', { ifMatch: second.etag });
  await sdk.data.delete('user', 'settings'); // no value any more: still fine
  assert.equal(await sdk.data.get('user', 'settings'), null);
});

test('data: list pages through the keys in order, with a cursor while pages are full', async (t) => {
  const { sdk } = setupData(t);
  await sdk.init();
  for (const key of ['k/c', 'k/a', 'k/e', 'k/b', 'k/d', 'other']) await sdk.data.set('tenant', key, key);
  const first = await sdk.data.list('tenant', { prefix: 'k/', limit: 2 });
  assert.deepEqual(first.items.map((e) => e.key), ['k/a', 'k/b']);
  assert.equal(typeof first.cursor, 'string');
  const second = await sdk.data.list('tenant', { prefix: 'k/', limit: 2, cursor: first.cursor });
  assert.deepEqual(second.items.map((e) => e.key), ['k/c', 'k/d']);
  const third = await sdk.data.list('tenant', { prefix: 'k/', limit: 2, cursor: second.cursor });
  assert.deepEqual(third, { items: [third.items[0]], cursor: null });
  assert.equal(third.items[0].key, 'k/e');
  // A full page has a cursor even when it is the last one; the page after it is empty.
  const full = await sdk.data.list('tenant', { prefix: 'k/', limit: 5 });
  assert.equal(full.items.length, 5);
  assert.deepEqual(await sdk.data.list('tenant', { prefix: 'k/', limit: 5, cursor: full.cursor }), { items: [], cursor: null });
  assert.equal((await sdk.data.list('tenant')).items.length, 6);
  await assert.rejects(sdk.data.list('tenant', { cursor: '!!not-a-cursor' }), { code: 'invalid_request' });
  await assert.rejects(sdk.data.list('tenant', { cursor: 'Lw' }), { code: 'invalid_request' }); // stands for "/", not a key
});

test('data: keys, values and options are checked by the SDK and by the host', async (t) => {
  const { sdk } = setupData(t);
  await sdk.init();
  for (const key of ['', '/a', 'a//b', 'a b', 'caf\u00e9', 'a'.repeat(201), 'a?b', 1]) {
    await assert.rejects(sdk.data.get('user', key), { code: 'invalid_request' }, String(key));
    await assert.rejects(sdk.request('appdata.get', { scope: 'user', key }), { code: 'invalid_request' }, String(key));
  }
  assert.equal(Rante.internals.dataKeyProblem('a'.repeat(200)), null);
  assert.equal(Rante.internals.dataKeyProblem('Notes/2026-12-28_a.b:c'), null);
  await assert.rejects(sdk.data.get('company', 'a'), { code: 'invalid_request' });
  await assert.rejects(sdk.request('appdata.get', { scope: 'company', key: 'a' }), { code: 'invalid_request' });

  const largest = 'x'.repeat(65536 - 2); // 65,536 bytes as JSON, with its quotes
  await sdk.data.set('user', 'big', largest);
  await assert.rejects(sdk.data.set('user', 'big', largest + 'x'), { code: 'invalid_request' });
  await assert.rejects(sdk.request('appdata.set', { scope: 'user', key: 'big', value: largest + 'x' }), { code: 'invalid_request' });
  await assert.rejects(sdk.data.set('user', 'k', '\u00e9'.repeat(32768)), { code: 'invalid_request' }); // two bytes each
  await assert.rejects(sdk.data.set('user', 'k', undefined), { code: 'invalid_request' });
  await assert.rejects(sdk.data.set('user', 'k', 1, { ifMatch: 'e', ifNoneMatch: '*' }), { code: 'invalid_request' });
  await assert.rejects(sdk.data.set('user', 'k', 1, { ifNoneMatch: 'etag' }), { code: 'invalid_request' });
  await assert.rejects(sdk.data.delete('user', 'k', { ifNoneMatch: '*' }), { code: 'invalid_request' });
  const many = Array.from({ length: 51 }, (_, i) => `k${i}`);
  await assert.rejects(sdk.data.getMany('user', []), { code: 'invalid_request' });
  await assert.rejects(sdk.data.getMany('user', many), { code: 'invalid_request' });
  await assert.rejects(sdk.request('appdata.getMany', { scope: 'user', keys: many }), { code: 'invalid_request' });
  await assert.rejects(sdk.data.list('user', { limit: 101 }), { code: 'invalid_request' });
  await assert.rejects(sdk.data.list('user', { prefix: '/a' }), { code: 'invalid_request' });
});

test('data: each scope needs its own permission, in the SDK and in the host; usage covers the granted scopes', async (t) => {
  const { sdk, events } = setupData(t, { bridge: { permissions: ['appdata.user'] } });
  await sdk.init();
  await sdk.data.set('user', 'a', 1);
  await assert.rejects(sdk.data.set('tenant', 'a', 1), { code: 'permission_denied' });
  await assert.rejects(sdk.request('appdata.set', { scope: 'tenant', key: 'a', value: 1 }), { code: 'permission_denied' });
  assert.ok(events.some((e) => e.type === 'rejected' && e.detail.method === 'appdata.set'));
  assert.deepEqual(await sdk.data.usage(), { user: { bytes: 1, keys: 1, maxBytes: 5242880, maxKeys: 2000 } });

  const other = setupData(t, { bridge: { permissions: ['user.read'] } });
  await other.sdk.init();
  await assert.rejects(other.sdk.data.usage(), { code: 'permission_denied' });
  await assert.rejects(other.sdk.request('appdata.usage', {}), { code: 'permission_denied' });
});

test('data: each person has their own user scope; admin/ keys in the tenant scope need a tenant administrator', async (t) => {
  let who = 'person-1';
  let admin = false;
  const { sdk, store } = setupData(t, { store: { userId: () => who, tenantAdmin: () => admin } });
  await sdk.init();
  await sdk.data.set('user', 'draft', 'one');
  await sdk.data.set('tenant', 'shared', 'all');
  who = 'person-2';
  assert.equal(await sdk.data.get('user', 'draft'), null);
  assert.equal((await sdk.data.get('tenant', 'shared')).value, 'all');
  await assert.rejects(sdk.data.set('tenant', 'admin/policy', { on: true }), { code: 'permission_denied' });
  admin = true;
  await sdk.data.set('tenant', 'admin/policy', { on: true });
  admin = false;
  assert.deepEqual((await sdk.data.get('tenant', 'admin/policy')).value, { on: true }); // everyone can read it
  await assert.rejects(sdk.data.delete('tenant', 'admin/policy'), { code: 'permission_denied' });
  await sdk.data.set('user', 'admin/mine', 1); // only the tenant scope keeps admin/ keys for administrators
  store.clear();
  assert.equal(await sdk.data.get('tenant', 'shared'), null);
});

test('data: a write with no room is quota_exceeded; limits can only be lowered', async (t) => {
  const { sdk, store } = setupData(t, { store: { limits: { userKeys: 2, tenantBytes: 10, installationBytes: 20, userBytes: 1e12 } } });
  await sdk.init();
  assert.equal(store.limits.userKeys, 2);
  assert.equal(store.limits.userBytes, 5242880);
  await sdk.data.set('user', 'a', 1);
  await sdk.data.set('user', 'b', 2);
  await assert.rejects(sdk.data.set('user', 'c', 3), { code: 'quota_exceeded' }); // a third key
  await sdk.data.set('user', 'a', 10); // a key that has a value needs no room for another key
  await sdk.data.set('tenant', 't', '12345678'); // 10 bytes as JSON
  await assert.rejects(sdk.data.set('tenant', 't', '123456789'), { code: 'quota_exceeded' });
  await sdk.data.set('tenant', 't', 'short'); // a smaller value always fits
  // The installation now holds 2 + 1 + 7 = 10 bytes of its 20.
  await assert.rejects(sdk.data.set('user', 'b', '1234567890'), { code: 'quota_exceeded' }); // 21 bytes
  await sdk.data.set('user', 'b', '123456789'); // exactly 20
  const usage = await sdk.data.usage();
  assert.deepEqual(usage.tenant, { bytes: 7, keys: 1, maxBytes: 10, maxKeys: 20000 });
  assert.deepEqual(usage.user, { bytes: 13, keys: 2, maxBytes: 5242880, maxKeys: 2 });
});

test('host errors: conflict and quota_exceeded reach the app; a code the SDK does not know is host_error', async (t) => {
  const { toError } = Rante.internals;
  assert.equal(toError({ code: 'conflict', message: 'm' }).code, 'conflict');
  assert.equal(toError({ code: 'quota_exceeded', message: 'm' }).code, 'quota_exceeded');
  const unknown = toError({ code: 'gone_fishing', message: 'A newer host said no.' });
  assert.deepEqual([unknown.code, unknown.message], ['host_error', 'A newer host said no.']);
  assert.equal(toError('nope').code, 'host_error');
  const { sdk } = setup(t, {
    bridge: {
      permissions: ['appdata.user'],
      handlers: { 'appdata.set': () => { const e = new Error('Changed meanwhile.'); e.code = 'conflict'; throw e; } }
    }
  });
  await sdk.init();
  await assert.rejects(sdk.data.set('user', 'k', 1), { code: 'conflict', message: 'Changed meanwhile.' });
});

test('APPDATA_LIMITS and etags follow the contract', () => {
  assert.deepEqual(Object.assign({}, RanteHost.APPDATA_LIMITS), {
    valueBytes: 65536, keyLength: 200, tenantBytes: 52428800, tenantKeys: 20000, userBytes: 5242880, userKeys: 2000,
    installationBytes: 262144000, getMany: 50, listPage: 100
  });
  assert.ok(Object.isFrozen(RanteHost.APPDATA_LIMITS));
  const { etagOf } = RanteHost.internals;
  assert.equal(etagOf(1), 'AAAAAAAAAAE'); // 8 bytes, base64url without padding
  assert.match(etagOf(2 ** 40 + 7), /^[A-Za-z0-9_-]{11}$/);
});

test('Rante.graph and Rante.data: not_connected before init, not_in_host outside a browser', async () => {
  const sdk = Rante.create(new FakeWindow(APP_ORIGIN));
  await assert.rejects(sdk.graph.get('/me'), { code: 'not_connected' });
  await assert.rejects(sdk.data.get('user', 'k'), { code: 'not_connected' });
  await assert.rejects(sdk.data.usage(), { code: 'not_connected' });
  await assert.rejects(Rante.graph.get('/me'), { code: 'not_in_host' });
  await assert.rejects(Rante.graph.upload('/drive/items', new Uint8Array(1)), { code: 'not_in_host' });
  await assert.rejects(Rante.data.list('user'), { code: 'not_in_host' });
});

// Error reports (0.4.0): errors.report carries an error's name, the app's own code and file:line frames of the app's
// own files, never the message. The SDK sends it only to a host that lists it in capabilities.

const SECRET = 'Card 4111 1111 1111 1111 declined for ada@example.com';
const WHERE = { origin: APP_ORIGIN, version: '1.0.0' };

/** A reference bridge that keeps the reports it gets. */
function setupReports(t, options) {
  options = options || {};
  const reports = [];
  const ctx = setup(t, {
    bridge: Object.assign({
      handlers: { 'errors.report': (report) => { reports.push(report); } },
      maxRequestsPerSecond: 1000
    }, options.bridge)
  });
  return Object.assign(ctx, { reports });
}

/** A host page that answers hello itself, listing only the given capabilities, and keeps the methods it is asked. */
function setupBareHost(t, capabilities) {
  const hostWin = new FakeWindow(HOST_ORIGIN);
  const appWin = new FakeWindow(APP_ORIGIN);
  frame(hostWin, appWin);
  const methods = [];
  hostWin.addEventListener('message', (event) => {
    if (!event.data || event.data.type !== 'hello') return;
    const channel = new MessageChannel();
    t.after(() => channel.port1.close());
    channel.port1.onmessage = (e) => {
      methods.push(e.data.method);
      channel.port1.postMessage({ id: e.data.id, result: {} });
    };
    event.source.postMessage({
      rante: 1, type: 'connect', nonce: event.data.nonce, protocol: 1, host: { name: 'portal' }, app: APP,
      permissions: [], capabilities, locale: 'en-US', theme: 'light'
    }, APP_ORIGIN, [channel.port2]);
  });
  const sdk = Rante.create(appWin);
  t.after(() => sdk.disconnect());
  return { sdk, appWin, methods };
}

async function until(check) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
}

test('errors: reportError sends the name, the code and the app\'s own frames, never the message', async (t) => {
  const { sdk, reports } = setupReports(t);
  const info = await sdk.init();
  assert.ok(info.capabilities.includes('errors.report'));
  assert.equal(sdk.supports('errors.report'), true);
  const error = new TypeError(SECRET);
  error.stack = `TypeError: ${SECRET}\n` +
    `    at saveCard (${APP_ORIGIN}/1.0.0/assets/app-3f9a1c.js:120:17)\n` +
    `    at ${APP_ORIGIN}/1.0.0/index.html?rante_frame=${BUNDLE_TOKEN}#/cards:9:2\n`;
  error.detail = SECRET;
  assert.equal(await sdk.reportError(error, { code: 'card.save-failed' }), undefined);
  await sdk.reportError(new Error(SECRET), { handled: false });
  assert.deepEqual(reports, [
    {
      name: 'TypeError', code: 'card.save-failed', handled: true,
      frames: [{ path: 'assets/app-3f9a1c.js', line: 120, column: 17 }, { path: 'index.html', line: 9, column: 2 }]
    },
    { name: 'Error', handled: false, frames: [] }
  ]);
  const sent = JSON.stringify(reports);
  for (const part of ['4111', 'ada@', 'declined', 'rante_frame', BUNDLE_TOKEN, 'cards']) assert.ok(!sent.includes(part), part);

  // What the SDK builds has exactly these fields, whatever the error holds.
  const report = Rante.internals.errorReport(Object.assign(new Error(SECRET), { code: 'raw', cause: SECRET }), { code: 'ok' }, WHERE);
  assert.deepEqual(Object.keys(report), ['name', 'code', 'handled', 'frames']);
  assert.equal(report.code, 'ok');
  assert.ok(!JSON.stringify(report).includes('4111'));
});

test('errors: frames are read from V8 (Chrome, Edge), SpiderMonkey (Firefox) and JavaScriptCore (Safari) stacks', () => {
  const { stackFrames } = Rante.internals;
  const expected = [
    { path: 'assets/app.js', line: 120, column: 17 },
    { path: 'assets/app.js', line: 200, column: 5 },
    { path: 'assets/vendor.js', line: 3, column: 9 }
  ];
  const chrome = [
    `TypeError: ${SECRET} (${APP_ORIGIN}/1.0.0/assets/message.js:1:1)`, // the message line is never read
    `    at renderTotals (${APP_ORIGIN}/1.0.0/assets/app.js:120:17)`,
    `    at ${APP_ORIGIN}/1.0.0/assets/app.js:200:5`,
    '    at Array.forEach (<anonymous>)',
    `    at eval (eval at run (${APP_ORIGIN}/1.0.0/assets/app.js:1:1), <anonymous>:1:1)`,
    `    at async new Loader (${APP_ORIGIN}/1.0.0/assets/vendor.js:3:9)`
  ].join('\n');
  const firefox = [
    `renderTotals@${APP_ORIGIN}/1.0.0/assets/app.js:120:17`,
    `@${APP_ORIGIN}/1.0.0/assets/app.js:200:5`,
    `@${APP_ORIGIN}/1.0.0/assets/app.js line 2 > eval:1:1`,
    `async*Loader/<@${APP_ORIGIN}/1.0.0/assets/vendor.js?v=2#top:3:9`,
    ''
  ].join('\n');
  const safari = [
    `renderTotals@${APP_ORIGIN}/1.0.0/assets/app.js:120:17`,
    `global code@${APP_ORIGIN}/1.0.0/assets/app.js:200:5`,
    'forEach@[native code]',
    `module code@${APP_ORIGIN}/1.0.0/assets/vendor.js:3:9`
  ].join('\n');
  for (const [browser, stack] of [['Chrome', chrome], ['Firefox', firefox], ['Safari', safari]]) {
    assert.deepEqual(stackFrames(stack, WHERE), expected, browser);
    assert.deepEqual(stackFrames(stack.replace(/\n/g, '\r\n'), WHERE), expected, `${browser}, CRLF`);
  }
  const deep = Array.from({ length: 8 }, (_, i) => `    at f${i} (${APP_ORIGIN}/1.0.0/app.js:${i + 1}:1)`);
  assert.deepEqual(stackFrames(['Error: x'].concat(deep).join('\n'), WHERE).map((f) => f.line), [1, 2, 3, 4, 5]);
  assert.deepEqual(stackFrames('', WHERE), []);
  assert.deepEqual(stackFrames(undefined, WHERE), []);
  assert.deepEqual(stackFrames(`Error: ${SECRET}`, WHERE), []);
});

test('errors: only frames in files on the page\'s own origin are kept', () => {
  const { stackFrames } = Rante.internals;
  const others = [
    'https://cdn.example.com/lib.js',
    `${APP_ORIGIN}:8443/1.0.0/app.js`,
    `${APP_ORIGIN.replace('https:', 'http:')}/1.0.0/app.js`,
    `${APP_ORIGIN}.evil.example/1.0.0/app.js`,
    'https://portal.rante.com/assets/index.js',
    'chrome-extension://abcdefghijklmnop/content.js',
    'webpack-internal:///./src/app.js',
    `blob:${APP_ORIGIN}/5c1e-77`,
    '/1.0.0/app.js'
  ];
  const stack = ['Error: x'].concat(others.map((url) => `    at f (${url}:1:1)`), `    at g (${APP_ORIGIN}/1.0.0/app.js:2:3)`).join('\n');
  assert.deepEqual(stackFrames(stack, WHERE), [{ path: 'app.js', line: 2, column: 3 }]);
  // An origin that is not an http(s) origin keeps nothing.
  assert.deepEqual(stackFrames(stack, { origin: 'null', version: '1.0.0' }), []);
  assert.deepEqual(stackFrames(stack, {}), []);
  assert.deepEqual(stackFrames(stack, undefined), []);
});

test('errors: the path drops the /{version}/ folder of the app\'s version, and the query and hash', () => {
  const { stackFrames } = Rante.internals;
  const paths = (where, urls) =>
    stackFrames(['Error: x'].concat(urls.map((u) => `    at f (${APP_ORIGIN}${u}:1:1)`)).join('\n'), where).map((f) => f.path);
  assert.deepEqual(paths(WHERE, ['/1.0.0/app.js', '/1.0.0/assets/app.js?v=2#x', '/2.0.0/app.js', '/static/js/main.js', '/1.0.0x/app.js']),
    ['app.js', 'assets/app.js', '/2.0.0/app.js', '/static/js/main.js', '/1.0.0x/app.js']);
  assert.deepEqual(paths({ origin: APP_ORIGIN, version: '1.0.0+build.5' }, ['/1.0.0+build.5/app.js']), ['app.js']);
  // When the host did not say which version it opened, a version-like first folder is dropped.
  assert.deepEqual(paths({ origin: APP_ORIGIN }, ['/1.2.3/app.js', '/1.2.3-beta.1/app.js', '/v1/app.js', '/static/app.js']),
    ['app.js', 'app.js', '/v1/app.js', '/static/app.js']);
  // Paths and numbers Rante does not accept are left out.
  assert.deepEqual(paths(WHERE, ['/1.0.0/my%20app.js', '/1.0.0/caf%C3%A9.js', `/1.0.0/${'a'.repeat(257)}`, '/1.0.0/']), []);
  assert.deepEqual(paths(WHERE, [`/1.0.0/${'a'.repeat(256)}`]), ['a'.repeat(256)]);
  const numbers = `Error: x\n    at f (${APP_ORIGIN}/1.0.0/app.js:10000001:1)\n    at g (${APP_ORIGIN}/1.0.0/app.js:10000000:0)`;
  assert.deepEqual(stackFrames(numbers, WHERE), [{ path: 'app.js', line: 10000000, column: 0 }]);
});

test('errors: names and codes are cut to what Rante accepts', () => {
  const { errorName, errorReport } = Rante.internals;
  const named = (name) => Object.assign(new Error(SECRET), { name });
  assert.equal(errorName(new TypeError(SECRET)), 'TypeError');
  assert.equal(errorName(named('Payment.Declined_$2')), 'Payment.Declined_$2');
  assert.equal(errorName(named(`Declined ${SECRET}`)), 'Declined');
  assert.equal(errorName(named('Declined:4111')), 'Declined');
  assert.equal(errorName(named('a'.repeat(100))), 'a'.repeat(64));
  assert.equal(errorName(named('1st')), 'Error');
  assert.equal(errorName(named('.hidden')), 'Error');
  assert.equal(errorName(named('')), 'Error');
  assert.equal(errorName(named('\u00c9chec')), 'Error');
  assert.equal(errorName(named(42)), 'object'); // not a string: the type of the value
  assert.equal(errorName(SECRET), 'string');
  assert.equal(errorName(42), 'number');
  assert.equal(errorName(undefined), 'undefined');
  assert.equal(errorName(null), 'object');
  assert.equal(errorName({ get name() { throw new Error(SECRET); } }), 'Error');

  for (const code of ['save-failed', 'card.declined_2', 'a'.repeat(64), '0']) {
    assert.equal(errorReport(new Error(SECRET), { code }, WHERE).code, code, code);
  }
  for (const code of ['Save-Failed', 'save failed', '', 'a'.repeat(65), 'caf\u00e9', 'a/b', 42, null]) {
    assert.ok(!('code' in errorReport(new Error(SECRET), { code }, WHERE)), String(code));
  }
  assert.equal(errorReport(new Error(SECRET), undefined, WHERE).handled, true);
  assert.equal(errorReport(new Error(SECRET), { handled: false }, WHERE).handled, false);
  assert.equal(errorReport(new Error(SECRET), 'not options', WHERE).name, 'Error');
});

test('errors: the host refuses any other shape, and answers { ok: true } whatever its handler does', async (t) => {
  const { sdk } = setupReports(t, {
    bridge: { handlers: { 'errors.report': () => { throw new Error('the report store is down'); } } }
  });
  await sdk.init();
  const f = { path: 'app.js', line: 1, column: 1 };
  const refused = [
    {}, { handled: true }, { name: 'Error' }, { name: 'Error', handled: 'yes' },
    { name: 'Error', handled: true, message: SECRET }, { name: 'Error', handled: true, stack: 'x' },
    { name: '1st', handled: true }, { name: 'Error x', handled: true }, { name: 'a'.repeat(65), handled: true },
    { code: 'Save', handled: true }, { name: 'Error', code: '', handled: true }, { name: null, code: 'x', handled: true },
    { name: 'Error', handled: true, frames: [f, f, f, f, f, f] },
    { name: 'Error', handled: true, frames: 'app.js:1:1' },
    { name: 'Error', handled: true, frames: [Object.assign({}, f, { path: 'app.js?v=1' })] },
    { name: 'Error', handled: true, frames: [Object.assign({}, f, { path: '' })] },
    { name: 'Error', handled: true, frames: [Object.assign({}, f, { line: 10000001 })] },
    { name: 'Error', handled: true, frames: [Object.assign({}, f, { column: 1.5 })] },
    { name: 'Error', handled: true, frames: [Object.assign({}, f, { line: -1 })] },
    { name: 'Error', handled: true, frames: [Object.assign({}, f, { text: SECRET })] },
    { name: 'Error', handled: true, frames: [null] }
  ];
  for (const params of refused) {
    await assert.rejects(sdk.request('errors.report', params), { code: 'invalid_request' }, JSON.stringify(params));
  }
  assert.deepEqual(await sdk.request('errors.report', { code: 'save-failed', handled: false }), { ok: true });
  assert.deepEqual(await sdk.request('errors.report', { name: 'Error', handled: true, frames: [] }), { ok: true });
  assert.deepEqual(await sdk.request('errors.report', { name: 'Error', code: 'x', handled: true, frames: [f, f, f, f, f] }), { ok: true });
  assert.equal(await sdk.reportError(new Error(SECRET)), undefined);
  assert.equal(RanteHost.internals.paramsProblem('errors.report', { name: '$x.y_z', handled: false }), null);
});

test('errors: without errors.report in the host\'s capabilities nothing is sent and nothing is listened to', async (t) => {
  const { sdk, appWin, methods } = setupBareHost(t, ['frame.ready', 'context.get']);
  await sdk.init();
  assert.equal(sdk.supports('errors.report'), false);
  assert.equal(appWin.listenerCount('error'), 0);
  assert.equal(appWin.listenerCount('unhandledrejection'), 0);
  assert.equal(await sdk.reportError(new Error(SECRET), { code: 'x' }), undefined);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(methods, ['frame.ready']);
  // Before init, and outside a browser, reportError resolves and sends nothing as well.
  assert.equal(await Rante.create(new FakeWindow(APP_ORIGIN)).reportError(new Error(SECRET)), undefined);
  assert.equal(await Rante.reportError(new Error(SECRET)), undefined);
});

test('errors: init reports uncaught errors and unhandled rejections, with listeners added once', async (t) => {
  const { sdk, appWin, reports } = setupReports(t);
  await sdk.init();
  await sdk.init();
  assert.equal(appWin.listenerCount('error'), 1);
  assert.equal(appWin.listenerCount('unhandledrejection'), 1);

  const error = new RangeError(SECRET);
  error.stack = `RangeError: ${SECRET}\n    at tick (${APP_ORIGIN}/1.0.0/app.js:7:3)`;
  appWin.dispatch('error', { error, message: `Uncaught RangeError: ${SECRET}`, filename: `${APP_ORIGIN}/1.0.0/other.js`, lineno: 1, colno: 1 });
  appWin.dispatch('unhandledrejection', { reason: Object.assign(new Error(SECRET), { name: 'AbortError', stack: '' }) });
  // A thrown string has no stack: the event's own place is the frame.
  appWin.dispatch('error', { error: SECRET, message: `Uncaught ${SECRET}`, filename: `${APP_ORIGIN}/1.0.0/app.js?x=1`, lineno: 12, colno: 5 });
  appWin.dispatch('unhandledrejection', { reason: undefined });
  appWin.dispatch('error', null); // ignored, and never throws
  await until(() => reports.length === 4);
  assert.deepEqual(reports, [
    { name: 'RangeError', handled: false, frames: [{ path: 'app.js', line: 7, column: 3 }] },
    { name: 'AbortError', handled: false, frames: [] },
    { name: 'string', handled: false, frames: [{ path: 'app.js', line: 12, column: 5 }] },
    { name: 'undefined', handled: false, frames: [] }
  ]);
  assert.ok(!JSON.stringify(reports).includes('4111'));

  // disconnect removes the listeners; the next connection adds them again, once.
  sdk.disconnect();
  assert.equal(appWin.listenerCount('error'), 0);
  assert.equal(appWin.listenerCount('unhandledrejection'), 0);
  await sdk.init();
  assert.equal(appWin.listenerCount('error'), 1);
  assert.equal(appWin.listenerCount('unhandledrejection'), 1);
});

test('errors: init({ reportErrors: false }) adds no listeners; reportError still works', async (t) => {
  const { sdk, appWin, reports } = setupReports(t);
  await sdk.init({ reportErrors: false });
  assert.equal(appWin.listenerCount('error'), 0);
  assert.equal(appWin.listenerCount('unhandledrejection'), 0);
  await sdk.reportError(new Error(SECRET), { code: 'manual' });
  assert.deepEqual(reports, [{ name: 'Error', code: 'manual', handled: true, frames: [] }]);
});

test('errors: at most 20 reports a minute leave the app', async (t) => {
  const { sdk, reports } = setupReports(t);
  await sdk.init();
  await Promise.all(Array.from({ length: 25 }, (_, i) => sdk.reportError(new Error(SECRET), { code: `e${i}` })));
  assert.equal(reports.length, 20);
  assert.deepEqual(reports.slice(0, 2).map((r) => r.code), ['e0', 'e1']);
});

test('errors: a bundle app in an opaque origin reports paths in its version folder', async (t) => {
  const reports = [];
  const { sdk } = setupBundle(t, { bridge: { handlers: { 'errors.report': (r) => { reports.push(r); } } } });
  await sdk.init();
  const error = new Error(SECRET);
  error.stack = `Error: ${SECRET}\n    at go (${APP_ORIGIN}/1.0.0/js/app.js:4:2)\n    at ${APP_ORIGIN}/1.0.0/index.html?rante_frame=${BUNDLE_TOKEN}:1:1`;
  await sdk.reportError(error);
  assert.deepEqual(reports, [{
    name: 'Error', handled: true, frames: [{ path: 'js/app.js', line: 4, column: 2 }, { path: 'index.html', line: 1, column: 1 }]
  }]);
});
