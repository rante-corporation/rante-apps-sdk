/*! Rante Apps host bridge 0.2.0 - https://github.com/rante-corporation/rante-apps-sdk - MIT License
 * The host side of the Rante Apps protocol (docs/protocol.md): the page that embeds an app's iframe answers the app's
 * requests here. This is the reference implementation Rante's own pages follow, and what the SDK is tested against.
 * Every request is checked against the permissions the tenant granted, whatever the app claims.
 *
 * External app (on its own https origin):
 *
 *   const bridge = RanteHost.createBridge({
 *     window, frame: iframeElement, appOrigin: 'https://app.example.com',
 *     app: { id, version }, permissions: ['user.read'], host: { name: 'portal' },
 *     handlers: { 'context.get': () => ({ user: {...}, tenant: {...} }) },
 *     onEvent: (type, detail) => { ... }   // connected, ready, resize, title, rejected
 *   });
 *
 * Bundle app (served by the Rante Gallery, https://{app}.gallerycdn.rante.com, in an opaque origin):
 *
 *   const target = RanteHost.bundleFrameTarget({ appId, version, frameUrl, frameToken });
 *   if (target.problem) return showCannotOpen();
 *   const bridge = RanteHost.createBundleBridge({
 *     window, frame: iframeElement, src: target.src, frameToken: target.frameToken,
 *     app: { id: appId, version }, permissions: ['user.read'], host: { name: 'portal' }, handlers, onEvent
 *   });
 *   iframeElement.src = target.src;
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root && root.document && !root.RanteHost) root.RanteHost = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '0.2.0';
  var PROTOCOL_VERSION = 1;
  var APP_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/;
  var DEV_APP_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
  var ERROR_CODES = ['permission_denied', 'not_supported', 'invalid_request', 'rate_limited', 'unavailable', 'host_error'];
  var NOTIFICATION_KINDS = ['info', 'success', 'warning', 'error'];

  /** Bundle apps: the gallery's host names, the AppId format, the version path segment and the query parameter. */
  var GALLERY_HOST_SUFFIX = 'gallerycdn.rante.com';
  var GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var GALLERY_VERSION = /^[0-9A-Za-z.+-]{1,64}$/;
  var FRAME_PARAM = 'rante_frame';
  /** The origin a sandboxed document without allow-same-origin posts from. */
  var OPAQUE_ORIGIN = 'null';

  /**
   * The frame's sandbox. A frame's effective sandbox is the intersection of these flags and the sandbox in the
   * document's own Content-Security-Policy, so a bundle frame asks for exactly the flags the gallery serves: never
   * allow-same-origin, never allow-popups-to-escape-sandbox, never top navigation.
   */
  var BUNDLE_SANDBOX = ['allow-scripts', 'allow-forms', 'allow-popups', 'allow-modals', 'allow-downloads'];
  var EXTERNAL_SANDBOX = ['allow-scripts', 'allow-same-origin', 'allow-forms', 'allow-popups', 'allow-popups-to-escape-sandbox', 'allow-downloads'];

  /** Which permission each method needs. Methods not listed here need none. */
  var METHOD_SCOPES = {
    'auth.getToken': 'auth.token',
    'notifications.show': 'notifications',
    'navigation.open': 'navigation'
  };
  var FRAME_METHODS = ['frame.ready', 'frame.resize', 'frame.setTitle'];
  var HANDLED_METHODS = ['context.get', 'auth.getToken', 'notifications.show', 'navigation.open'];

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function hostError(code, message) {
    var err = new Error(message);
    err.code = code;
    return err;
  }

  function parseUrl(value) {
    if (typeof value !== 'string' || typeof URL !== 'function') return null;
    try {
      return new URL(value);
    } catch (err) {
      return null;
    }
  }

  /** A bundle app's gallery label: its AppId as 32 lower-case hex digits, or null when the AppId is not a GUID. */
  function galleryLabel(appId) {
    return typeof appId === 'string' && GUID.test(appId) ? appId.replace(/-/g, '').toLowerCase() : null;
  }

  /** https://{label}.gallerycdn.rante.com, computed from the AppId alone, or null when the AppId is not a GUID. */
  function galleryOrigin(appId) {
    var label = galleryLabel(appId);
    return label ? 'https://' + label + '.' + GALLERY_HOST_SUFFIX : null;
  }

  /**
   * Checks the address a host is about to load for a bundle app. The origin is computed from the AppId, never taken
   * from the address; the path must start with /{version}/; the query must be exactly rante_frame=<frameToken>.
   * @param {{appId: string, version: string, frameUrl: string, frameToken: string, entryOrigin?: string}} options
   * @returns {{src: string, appOrigin: string, frameToken: string} | {problem: string}} the address to load, or why
   *   it must not be framed: frame_url, frame_origin or frame_token.
   */
  function bundleFrameTarget(options) {
    options = isObject(options) ? options : {};
    var url = parseUrl(options.frameUrl);
    if (!url || url.protocol !== 'https:' || url.username || url.password) return { problem: 'frame_url' };
    var origin = galleryOrigin(options.appId);
    if (!origin || url.origin !== origin) return { problem: 'frame_origin' };
    if (options.entryOrigin && options.entryOrigin !== origin) return { problem: 'frame_origin' };
    var version = typeof options.version === 'string' ? options.version : '';
    if (!GALLERY_VERSION.test(version) || version === '.' || version === '..' || url.pathname.indexOf('/' + version + '/') !== 0) {
      return { problem: 'frame_url' };
    }
    var token = typeof options.frameToken === 'string' ? options.frameToken : '';
    var params = [];
    url.searchParams.forEach(function (value, name) { params.push([name, value]); });
    if (!token || params.length !== 1 || params[0][0] !== FRAME_PARAM || params[0][1] !== token) return { problem: 'frame_token' };
    return { src: url.href, appOrigin: origin, frameToken: token };
  }

  /** Validates a request's params. Returns an error message, or null when they are acceptable. */
  function paramsProblem(method, params) {
    if (!isObject(params)) return 'params must be an object.';
    switch (method) {
      case 'frame.resize':
        return typeof params.height === 'number' && params.height >= 0 && params.height <= 100000 ? null : 'height must be 0 to 100000.';
      case 'frame.setTitle':
        return typeof params.title === 'string' && params.title.length <= 100 ? null : 'title must be a string of at most 100 characters.';
      case 'notifications.show':
        if (typeof params.message !== 'string' || params.message.length === 0 || params.message.length > 500) return 'message must be 1 to 500 characters.';
        return NOTIFICATION_KINDS.indexOf(params.kind) >= 0 ? null : 'kind must be info, success, warning or error.';
      case 'navigation.open':
        if (typeof params.url !== 'string' || params.url.length > 2048 || !/^https:\/\//.test(params.url)) return 'url must be an https:// address.';
        return params.target === 'blank' || params.target === 'self' ? null : 'target must be blank or self.';
      default:
        return null;
    }
  }

  /** Only what the granted permissions allow leaves the host, whatever the handler returned. */
  function filterContext(ctx, granted, defaults) {
    ctx = isObject(ctx) ? ctx : {};
    var out = { locale: typeof ctx.locale === 'string' ? ctx.locale : defaults.locale, theme: ctx.theme === 'dark' ? 'dark' : defaults.theme };
    var user = isObject(ctx.user) ? ctx.user : null;
    if (user && (granted.indexOf('user.read') >= 0 || granted.indexOf('user.email') >= 0)) {
      out.user = {};
      if (granted.indexOf('user.read') >= 0) {
        out.user.id = typeof user.id === 'string' ? user.id : undefined;
        out.user.displayName = typeof user.displayName === 'string' ? user.displayName : undefined;
      }
      if (granted.indexOf('user.email') >= 0 && typeof user.email === 'string') out.user.email = user.email;
    }
    var tenant = isObject(ctx.tenant) ? ctx.tenant : null;
    if (tenant && granted.indexOf('tenant.read') >= 0) {
      out.tenant = { id: typeof tenant.id === 'string' ? tenant.id : undefined, name: typeof tenant.name === 'string' ? tenant.name : undefined };
    }
    return out;
  }

  /**
   * Connects the host page to one app iframe for an external app, on the app's own origin.
   * @param {object} options see the header comment and rante-host.d.ts
   */
  function createBridge(options) {
    if (!isObject(options)) throw new TypeError('createBridge needs options.');
    checkFrameOptions(options);
    var appOrigin = options.appOrigin;
    if (typeof appOrigin !== 'string' || !(APP_ORIGIN.test(appOrigin) || (options.allowDevelopmentOrigin && DEV_APP_ORIGIN.test(appOrigin)))) {
      throw new TypeError('options.appOrigin must be the app\'s exact origin, such as https://app.example.com.');
    }
    return connectFrame(options, { bundle: false, appOrigin: appOrigin, frameToken: null });
  }

  /**
   * Connects the host page to one bundle app's iframe for one frame load. The app's document has an opaque origin, so
   * its hello counts only from this iframe's window, with origin "null" and the frame token of options.src; connect is
   * then posted to that window with "*", the only target an opaque origin receives.
   * @param {object} options see the header comment and rante-host.d.ts
   */
  function createBundleBridge(options) {
    if (!isObject(options)) throw new TypeError('createBundleBridge needs options.');
    checkFrameOptions(options);
    var app = isObject(options.app) ? options.app : {};
    if (!galleryOrigin(app.id)) throw new TypeError('options.app.id must be the app\'s AppId, a GUID.');
    if (typeof options.frameToken !== 'string' || options.frameToken.length === 0) {
      throw new TypeError('options.frameToken must be the frame token of this frame load.');
    }
    var target = bundleFrameTarget({ appId: app.id, version: app.version, frameUrl: options.src, frameToken: options.frameToken });
    if (target.problem) {
      throw new TypeError('options.src must be this app\'s gallery address for app.version, with ?' + FRAME_PARAM +
        '=<frameToken> (' + target.problem + ').');
    }
    return connectFrame(options, { bundle: true, appOrigin: target.appOrigin, frameToken: target.frameToken });
  }

  function checkFrameOptions(options) {
    var win = options.window;
    if (!win || typeof win.addEventListener !== 'function') throw new TypeError('options.window must be the host window.');
    if (!options.frame) throw new TypeError('options.frame must be the app iframe (or an object with contentWindow).');
  }

  /** The bridge itself; the caller has checked options.window, options.frame and the profile. */
  function connectFrame(options, profile) {
    var win = options.window;
    var frame = options.frame;
    var MessageChannelImpl = options.MessageChannel || win.MessageChannel || (typeof MessageChannel !== 'undefined' ? MessageChannel : null);
    if (!MessageChannelImpl) throw new TypeError('MessageChannel is not available.');

    var app = isObject(options.app) ? { id: options.app.id, version: options.app.version } : {};
    var granted = Array.isArray(options.permissions) ? options.permissions.filter(function (p) { return typeof p === 'string'; }) : [];
    var host = isObject(options.host) ? { name: options.host.name || 'rante', version: options.host.version || VERSION } : { name: 'rante', version: VERSION };
    var handlers = isObject(options.handlers) ? options.handlers : {};
    var onEvent = typeof options.onEvent === 'function' ? options.onEvent : function () {};
    var maxPerSecond = typeof options.maxRequestsPerSecond === 'number' ? options.maxRequestsPerSecond : 20;
    var now = typeof options.now === 'function' ? options.now : Date.now;
    var locale = typeof options.locale === 'string' ? options.locale : 'en-US';
    var theme = options.theme === 'dark' ? 'dark' : 'light';
    // External: the hello comes from the app's origin and connect goes to it. Bundle: the hello comes from an opaque
    // origin, so connect can only be posted with "*"; it still goes to this iframe's window and nowhere else.
    var helloOrigin = profile.bundle ? OPAQUE_ORIGIN : profile.appOrigin;
    var connectTarget = profile.bundle ? '*' : profile.appOrigin;

    var capabilities = FRAME_METHODS.concat(HANDLED_METHODS.filter(function (m) { return typeof handlers[m] === 'function'; }));
    var port = null;
    var disposed = false;
    var windowStart = 0;
    var windowCount = 0;

    function emit(type, detail) {
      try {
        onEvent(type, detail || {});
      } catch (err) {
        // The host page's own handler failed; the bridge carries on.
      }
    }

    function respond(target, id, result, error) {
      if (target !== port) return; // the connection was replaced meanwhile
      var message = error ? { id: id, error: error } : { id: id, result: result === undefined ? {} : result };
      try {
        target.postMessage(message);
      } catch (err) {
        target.postMessage({ id: id, error: { code: 'host_error', message: 'The host could not send its answer.' } });
      }
    }

    function closePort() {
      if (!port) return;
      port.onmessage = null;
      try {
        port.close();
      } catch (err) {
        // already closed
      }
      port = null;
    }

    function rateLimited() {
      var t = now();
      if (t - windowStart >= 1000) {
        windowStart = t;
        windowCount = 0;
      }
      windowCount++;
      return windowCount > maxPerSecond;
    }

    function onPortMessage(event) {
      var current = port;
      var msg = event && event.data;
      if (!isObject(msg) || typeof msg.id !== 'number' || typeof msg.method !== 'string') return;
      var id = msg.id;
      var method = msg.method;
      var params = msg.params === undefined ? {} : msg.params;

      if (rateLimited()) {
        respond(current, id, null, { code: 'rate_limited', message: 'Too many requests; slow down.' });
        return;
      }
      var scope = METHOD_SCOPES[method];
      if (scope && granted.indexOf(scope) < 0) {
        emit('rejected', { method: method, reason: 'permission_denied' });
        respond(current, id, null, { code: 'permission_denied', message: 'The app does not have the "' + scope + '" permission.' });
        return;
      }
      var problem = paramsProblem(method, params);
      if (problem) {
        respond(current, id, null, { code: 'invalid_request', message: problem });
        return;
      }
      if (FRAME_METHODS.indexOf(method) >= 0) {
        if (method === 'frame.ready') emit('ready', {});
        else if (method === 'frame.resize') emit('resize', { height: Math.ceil(params.height) });
        else emit('title', { title: params.title });
        respond(current, id, {});
        return;
      }
      var handler = HANDLED_METHODS.indexOf(method) >= 0 ? handlers[method] : null;
      if (typeof handler !== 'function') {
        respond(current, id, null, { code: 'not_supported', message: 'This Rante host does not support "' + method + '".' });
        return;
      }
      var context = { app: { id: app.id, version: app.version }, permissions: granted.slice() };
      Promise.resolve()
        .then(function () { return handler(params, context); })
        .then(function (result) {
          if (method === 'context.get') result = filterContext(result, granted, { locale: locale, theme: theme });
          else if (method === 'auth.getToken') {
            if (!isObject(result) || typeof result.token !== 'string' || typeof result.expiresOn !== 'number') {
              throw hostError('host_error', 'The host could not issue a token.');
            }
            result = { token: result.token, expiresOn: result.expiresOn };
          } else result = {};
          respond(current, id, result);
        })
        .catch(function (err) {
          var code = err && ERROR_CODES.indexOf(err.code) >= 0 ? err.code : 'host_error';
          var message = err && typeof err.message === 'string' && code !== 'host_error' ? err.message.slice(0, 300) : 'The host could not complete the request.';
          respond(current, id, null, { code: code, message: message });
        });
    }

    function onWindowMessage(event) {
      if (disposed || !event) return;
      if (event.source !== frame.contentWindow || event.origin !== helloOrigin) return;
      var data = event.data;
      if (!isObject(data) || data.rante !== PROTOCOL_VERSION || data.type !== 'hello') return;
      if (typeof data.nonce !== 'string' || data.nonce.length === 0 || data.nonce.length > 128) return;
      if (typeof data.appId === 'string' && typeof app.id === 'string' && data.appId.toLowerCase() !== app.id.toLowerCase()) {
        emit('rejected', { reason: 'app_mismatch', appId: data.appId });
        return;
      }
      // A bundle page proves it is the document the gallery served for this frame load: only it knows the token.
      if (profile.bundle && data.frame !== profile.frameToken) {
        emit('rejected', { reason: 'frame_token' });
        return;
      }
      // Each page load says hello again: the previous connection is replaced.
      closePort();
      var channel = new MessageChannelImpl();
      port = channel.port1;
      port.onmessage = onPortMessage;
      frame.contentWindow.postMessage({
        rante: PROTOCOL_VERSION,
        type: 'connect',
        nonce: data.nonce,
        protocol: PROTOCOL_VERSION,
        host: host,
        app: app,
        permissions: granted.slice(),
        capabilities: capabilities.slice(),
        locale: locale,
        theme: theme
      }, connectTarget, [channel.port2]);
      emit('connected', { sdk: typeof data.sdk === 'string' ? data.sdk.slice(0, 20) : undefined });
    }

    function sendEvent(name, data) {
      if (!port) return false;
      port.postMessage({ event: name, data: data || {} });
      return true;
    }

    win.addEventListener('message', onWindowMessage);

    return {
      isConnected: function () { return port !== null; },
      setTheme: function (value) {
        theme = value === 'dark' ? 'dark' : 'light';
        return sendEvent('theme.changed', { theme: theme });
      },
      notifyContextChanged: function () {
        return sendEvent('context.changed', {});
      },
      dispose: function () {
        disposed = true;
        win.removeEventListener('message', onWindowMessage);
        closePort();
      }
    };
  }

  /**
   * The iframe attributes Rante uses for an app. Bundle apps (served from gallerycdn.rante.com) get exactly the
   * gallery's own sandbox flags, without allow-same-origin: they run in an opaque origin and cannot reach rante.com
   * cookies or storage. Their frame sends no referrer, because the address carries the frame token.
   * @param {{hosting: 'bundle'|'external', permissions?: string[]}} app
   */
  function frameAttributes(app) {
    var external = !!(app && app.hosting === 'external');
    var allow = [];
    if (app && Array.isArray(app.permissions) && app.permissions.indexOf('clipboard.write') >= 0) allow.push('clipboard-write');
    return {
      sandbox: (external ? EXTERNAL_SANDBOX : BUNDLE_SANDBOX).join(' '),
      allow: allow.join('; '),
      referrerpolicy: external ? 'strict-origin' : 'no-referrer',
      loading: 'eager'
    };
  }

  return {
    version: VERSION,
    PROTOCOL_VERSION: PROTOCOL_VERSION,
    METHOD_SCOPES: METHOD_SCOPES,
    GALLERY_HOST_SUFFIX: GALLERY_HOST_SUFFIX,
    createBridge: createBridge,
    createBundleBridge: createBundleBridge,
    bundleFrameTarget: bundleFrameTarget,
    galleryOrigin: galleryOrigin,
    frameAttributes: frameAttributes,
    internals: { filterContext: filterContext, paramsProblem: paramsProblem, galleryLabel: galleryLabel }
  };
});
