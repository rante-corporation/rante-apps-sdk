/*! Rante Apps host bridge 0.4.0 - https://github.com/rante-corporation/rante-apps-sdk - MIT License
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
 *
 * Developing an app outside Rante: RanteHost.createMemoryAppData().handlers answer Rante.data from memory, with the
 * limits of Rante's own app storage. Without a 'graph.request' handler the bridge answers Rante.graph with
 * not_supported: there is no Rante backend behind it.
 *
 * Error reports (errors.report): the bridge always advertises them, checks their shape (a name, a code and file:line
 * frames, never text), passes each one to handlers['errors.report'] when there is one, and answers { ok: true }.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root && root.document && !root.RanteHost) root.RanteHost = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '0.4.0';
  var PROTOCOL_VERSION = 1;
  var APP_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/;
  var DEV_APP_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
  var ERROR_CODES = ['permission_denied', 'not_supported', 'invalid_request', 'rate_limited', 'unavailable', 'host_error',
    'conflict', 'quota_exceeded'];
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

  /**
   * Which permission each method needs. Methods not listed here need none, except graph.request (by its path, see
   * graphScope) and appdata.* (by their scope, see DATA_SCOPES).
   */
  var METHOD_SCOPES = {
    'auth.getToken': 'auth.token',
    'notifications.show': 'notifications',
    'navigation.open': 'navigation'
  };
  var FRAME_METHODS = ['frame.ready', 'frame.resize', 'frame.setTitle'];
  var DATA_METHODS = ['appdata.get', 'appdata.getMany', 'appdata.set', 'appdata.delete', 'appdata.list'];
  var HANDLED_METHODS = ['context.get', 'auth.getToken', 'notifications.show', 'navigation.open', 'graph.request']
    .concat(DATA_METHODS, ['appdata.usage']);

  /**
   * graph.request: the path is relative to /v1.0/tenants/{tenant}, where the tenant is the host's own (the person's
   * session), never the app's choice. Its first segment decides the permission: [for GET, for the other methods];
   * a person's departments (/me/departments, /users/{id}/departments) need graph:departments.read. Any other first
   * segment is not_supported. Rante checks the approval and the route again on its own servers, and runs every call as
   * the person using the app.
   */
  var GRAPH_ROUTES = {
    me: ['graph:me.read', 'graph:me.read'],
    users: ['graph:users.read', 'graph:users.read'],
    groups: ['graph:groups.read', 'graph:groups.read'],
    departments: ['graph:departments.read', 'graph:departments.read'],
    legalEntities: ['graph:legalentities.read', 'graph:legalentities.read'],
    drive: ['graph:drive.read', 'graph:drive.write'],
    'storage-accounts': ['graph:drive.read', 'graph:drive.write']
  };
  var GRAPH_METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];
  var GRAPH_BODY_METHODS = ['POST', 'PATCH', 'PUT'];
  var GRAPH_PATH_MAX = 2048;
  var GRAPH_BODY_MAX_BYTES = 262144;   // 256 KiB of JSON, as UTF-8
  var GRAPH_FILE_MAX_BYTES = 20971520; // 20 MiB
  var NO_GRAPH_BACKEND = 'This host has no Rante backend, so it cannot call Rante Graph. Rante.graph works when the ' +
    'app is opened from My apps in the Rante Portal.';

  /** App storage: the permission of each scope, and the limits of Rante's store (createMemoryAppData applies them). */
  var DATA_SCOPES = { user: 'appdata.user', tenant: 'appdata.tenant' };
  var DATA_KEY = /^[A-Za-z0-9._:\/-]{1,200}$/;
  var DATA_PREFIX = /^[A-Za-z0-9._:\/-]{0,200}$/;
  var APPDATA_LIMITS = Object.freeze({
    valueBytes: 65536,
    keyLength: 200,
    tenantBytes: 52428800,
    tenantKeys: 20000,
    userBytes: 5242880,
    userKeys: 2000,
    installationBytes: 262144000,
    getMany: 50,
    listPage: 100
  });
  /** The limits createMemoryAppData lets a developer lower, to see how the app handles quota_exceeded. */
  var QUOTA_LIMITS = ['tenantBytes', 'tenantKeys', 'userBytes', 'userKeys', 'installationBytes'];
  var BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  /**
   * errors.report: no permission, and no free text. A report is a way out of the frame to the app's publisher, so it
   * has only these fields, in these shapes: never a message or stack text.
   */
  var ERROR_METHOD = 'errors.report';
  var ERROR_FIELDS = ['name', 'code', 'handled', 'frames'];
  var ERROR_NAME = /^[A-Za-z_$][A-Za-z0-9_$.]{0,63}$/;
  var ERROR_CODE = /^[a-z0-9_.-]{1,64}$/;
  var FRAME_FIELDS = ['path', 'line', 'column'];
  var FRAME_PATH = /^[A-Za-z0-9._~\/-]{1,256}$/;
  var FRAME_NUMBER_MAX = 10000000;
  var ERROR_FRAMES_MAX = 5;

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function has(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  function isArrayBuffer(value) {
    return Object.prototype.toString.call(value) === '[object ArrayBuffer]';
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

  /** The length of a string in UTF-8 bytes. */
  function utf8Length(value) {
    var bytes = 0;
    for (var i = 0; i < value.length; i++) {
      var c = value.charCodeAt(i);
      if (c < 0x80) bytes += 1;
      else if (c < 0x800) bytes += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < value.length && (value.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        bytes += 4;
        i++;
      } else bytes += 3;
    }
    return bytes;
  }

  /** A value as JSON text, or undefined when it is not JSON (undefined, a function, a cycle, a BigInt). */
  function toJson(value) {
    try {
      var json = JSON.stringify(value);
      return typeof json === 'string' ? json : undefined;
    } catch (err) {
      return undefined;
    }
  }

  function base64url(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
      out += BASE64URL.charAt((n >> 18) & 63) + BASE64URL.charAt((n >> 12) & 63);
      if (i + 1 < bytes.length) out += BASE64URL.charAt((n >> 6) & 63);
      if (i + 2 < bytes.length) out += BASE64URL.charAt(n & 63);
    }
    return out;
  }

  function fromBase64url(value) {
    var bytes = [];
    var buffer = 0;
    var bits = 0;
    for (var i = 0; i < value.length; i++) {
      buffer = (buffer << 6) | BASE64URL.indexOf(value.charAt(i));
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buffer >> bits) & 255);
        buffer &= (1 << bits) - 1;
      }
    }
    return bytes;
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

  // ---- Rante Graph and app storage: the checks, the same as the SDK's (rante-sdk.js) ----

  /** Why a Rante Graph path cannot be sent, or null. Nothing in it may step out of /v1.0/tenants/{tenant}. */
  function graphPathProblem(path) {
    if (typeof path !== 'string' || path.length < 2 || path.length > GRAPH_PATH_MAX || path.charAt(0) !== '/') {
      return 'path must start with "/": it is relative to /v1.0/tenants/{tenant}, for example "/me" (at most ' +
        GRAPH_PATH_MAX + ' characters).';
    }
    if (!/^[\x21-\x7e]+$/.test(path)) {
      return 'path must be printable ASCII without spaces; encode names and IDs in it with encodeURIComponent.';
    }
    if (/\/\/|\.\.|\\|#|\?|%2f|%5c|%2e/i.test(path) || /\/\.(\/|$)/.test(path) || path.charAt(path.length - 1) === '/') {
      return 'path must not contain "//", "..", a "." segment, "\\", "#", "?" or an encoded "/", "\\" or ".", and ' +
        'must not end with "/" (pass query parameters in query).';
    }
    return null;
  }

  /** The permission a Rante Graph request needs, or null when apps cannot call the path through Rante. */
  function graphScope(method, path) {
    var segments = typeof path === 'string' ? path.split('/') : [];
    var first = segments[1];
    if (typeof first !== 'string' || !has(GRAPH_ROUTES, first)) return null;
    // A person's departments: /me/departments and /users/{id}/departments.
    if ((first === 'me' && segments[2] === 'departments') || (first === 'users' && segments[3] === 'departments')) {
      return 'graph:departments.read';
    }
    return GRAPH_ROUTES[first][method === 'GET' ? 0 : 1];
  }

  function graphQueryProblem(query) {
    if (query === undefined) return null;
    if (!isObject(query)) return 'query must be an object of parameter names and values.';
    var names = Object.keys(query);
    if (names.length > 50) return 'query has more than 50 parameters.';
    for (var i = 0; i < names.length; i++) {
      var value = query[names[i]];
      if (names[i].length === 0 || names[i].length > 100) return 'A query parameter name is 1 to 100 characters.';
      if (!(typeof value === 'string' && value.length <= 2048) && !(typeof value === 'number' && isFinite(value)) &&
          typeof value !== 'boolean') {
        return 'query.' + names[i] + ' must be a string of at most 2048 characters, a number or a boolean.';
      }
    }
    return null;
  }

  /** Why an upload's file name or media type cannot be sent, or null. */
  function fileProblem(name, type) {
    if (typeof name !== 'string' || name.length === 0 || name.length > 255 || /[\x00-\x1f\x7f\/\\]/.test(name)) {
      return 'The file needs a name of 1 to 255 characters without "/", "\\" or control characters.';
    }
    if (typeof type !== 'string' || !/^[\x20-\x7e]{1,255}$/.test(type)) return 'The file\'s type must be a media type such as "text/plain".';
    return null;
  }

  /** A JSON body only with POST, PUT or PATCH; a file only with POST; never both. */
  function graphParamsProblem(params) {
    if (GRAPH_METHODS.indexOf(params.method) < 0) return 'method must be GET, POST, PATCH, PUT or DELETE.';
    var problem = graphPathProblem(params.path) || graphQueryProblem(params.query);
    if (problem) return problem;
    if (params.body !== undefined && params.file !== undefined) return 'Send a body or a file, not both.';
    if (params.body !== undefined) {
      if (GRAPH_BODY_METHODS.indexOf(params.method) < 0) return 'A ' + params.method + ' request has no body.';
      var json = toJson(params.body);
      if (json === undefined) return 'body must be a JSON value.';
      if (utf8Length(json) > GRAPH_BODY_MAX_BYTES) return 'body is larger than 256 KiB as JSON.';
    }
    if (params.file !== undefined) {
      if (params.method !== 'POST') return 'Only a POST request carries a file.';
      if (!isObject(params.file) || !isArrayBuffer(params.file.data)) return 'file must be { name, type, data: ArrayBuffer }.';
      if (params.file.data.byteLength > GRAPH_FILE_MAX_BYTES) return 'file is larger than 20 MiB.';
      return fileProblem(params.file.name, params.file.type);
    }
    return null;
  }

  function dataKeyProblem(key) {
    if (typeof key !== 'string' || !DATA_KEY.test(key) || key.charAt(0) === '/' || key.indexOf('//') >= 0) {
      return 'A key is 1 to 200 characters of A-Z, a-z, 0-9, ".", "_", ":", "/" and "-", with no "/" at the start ' +
        'and no "//".';
    }
    return null;
  }

  function dataKeysProblem(keys) {
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > APPDATA_LIMITS.getMany) {
      return 'keys must be an array of 1 to ' + APPDATA_LIMITS.getMany + ' keys.';
    }
    for (var i = 0; i < keys.length; i++) {
      var problem = dataKeyProblem(keys[i]);
      if (problem) return problem;
    }
    return null;
  }

  function dataValueProblem(value) {
    var json = toJson(value);
    if (json === undefined) return 'value must be a JSON value.';
    return utf8Length(json) > APPDATA_LIMITS.valueBytes ? 'value is larger than 64 KiB as JSON.' : null;
  }

  /** ifMatch (set and delete) and ifNoneMatch (set only). */
  function preconditionProblem(params, forSet) {
    if (params.ifMatch !== undefined &&
        (typeof params.ifMatch !== 'string' || params.ifMatch.length === 0 || params.ifMatch.length > 64)) {
      return 'ifMatch must be the etag of the item.';
    }
    if (params.ifNoneMatch !== undefined && (!forSet || params.ifNoneMatch !== '*')) {
      return forSet ? 'ifNoneMatch can only be "*".' : 'delete takes no ifNoneMatch.';
    }
    if (params.ifMatch !== undefined && params.ifNoneMatch !== undefined) return 'Use ifMatch or ifNoneMatch, not both.';
    return null;
  }

  function dataListProblem(params) {
    if (params.prefix !== undefined &&
        (typeof params.prefix !== 'string' || !DATA_PREFIX.test(params.prefix) || params.prefix.charAt(0) === '/')) {
      return 'prefix must be the start of a key.';
    }
    if (params.cursor !== undefined && params.cursor !== null &&
        (typeof params.cursor !== 'string' || params.cursor.length === 0 || params.cursor.length > 1024)) {
      return 'cursor must be the cursor of the previous page.';
    }
    if (params.limit !== undefined && (typeof params.limit !== 'number' || Math.floor(params.limit) !== params.limit ||
        params.limit < 1 || params.limit > APPDATA_LIMITS.listPage)) {
      return 'limit must be a whole number from 1 to ' + APPDATA_LIMITS.listPage + '.';
    }
    return null;
  }

  function onlyFields(object, fields) {
    return Object.keys(object).every(function (name) { return fields.indexOf(name) >= 0; });
  }

  function frameNumber(value) {
    return typeof value === 'number' && Math.floor(value) === value && value >= 0 && value <= FRAME_NUMBER_MAX;
  }

  /** errors.report: { name?, code?, handled, frames? } with a name or a code, and nothing else. */
  function errorReportProblem(params) {
    if (!onlyFields(params, ERROR_FIELDS)) return 'A report has only name, code, handled and frames: never a message.';
    if (params.name !== undefined && (typeof params.name !== 'string' || !ERROR_NAME.test(params.name))) {
      return 'name must be 1 to 64 of A-Z, a-z, 0-9, "_", "$" and ".", and start with a letter, "_" or "$".';
    }
    if (params.code !== undefined && (typeof params.code !== 'string' || !ERROR_CODE.test(params.code))) {
      return 'code must be 1 to 64 of a-z, 0-9, "_", "." and "-".';
    }
    if (params.name === undefined && params.code === undefined) return 'A report needs a name or a code.';
    if (typeof params.handled !== 'boolean') return 'handled must be true or false.';
    if (params.frames === undefined) return null;
    if (!Array.isArray(params.frames) || params.frames.length > ERROR_FRAMES_MAX) return 'frames must be an array of at most 5 frames.';
    for (var i = 0; i < params.frames.length; i++) {
      var frame = params.frames[i];
      if (!isObject(frame) || !onlyFields(frame, FRAME_FIELDS) || typeof frame.path !== 'string' || !FRAME_PATH.test(frame.path) ||
          !frameNumber(frame.line) || !frameNumber(frame.column)) {
        return 'A frame is { path, line, column }: a path of 1 to 256 of A-Z, a-z, 0-9, ".", "_", "~", "/" and "-" ' +
          '(no query or hash), and a line and a column of 0 to 10000000.';
      }
    }
    return null;
  }

  /** A checked report as the bridge passes it on: the protocol's fields only. */
  function errorReportOf(params) {
    var report = {};
    if (params.name !== undefined) report.name = params.name;
    if (params.code !== undefined) report.code = params.code;
    report.handled = params.handled;
    if (params.frames !== undefined) {
      report.frames = params.frames.map(function (frame) { return { path: frame.path, line: frame.line, column: frame.column }; });
    }
    return report;
  }

  /**
   * What a request needs before its params are checked in full: { scopes } (any one of them is enough; an empty list
   * needs none), or { error } when it is refused first. For graph.request the method and path come first, then the
   * route (not_supported), then the permission.
   */
  function requestScopes(method, params) {
    if (has(METHOD_SCOPES, method)) return { scopes: [METHOD_SCOPES[method]] };
    if (method === 'graph.request') {
      if (!isObject(params) || GRAPH_METHODS.indexOf(params.method) < 0) {
        return { error: { code: 'invalid_request', message: 'method must be GET, POST, PATCH, PUT or DELETE.' } };
      }
      var problem = graphPathProblem(params.path);
      if (problem) return { error: { code: 'invalid_request', message: problem } };
      var scope = graphScope(params.method, params.path);
      if (!scope) {
        return { error: { code: 'not_supported', message: 'Apps cannot call /' + params.path.split('/')[1] + ' through Rante.' } };
      }
      return { scopes: [scope] };
    }
    if (method === 'appdata.usage') return { scopes: [DATA_SCOPES.user, DATA_SCOPES.tenant] };
    if (DATA_METHODS.indexOf(method) >= 0) {
      if (!isObject(params) || typeof params.scope !== 'string' || !has(DATA_SCOPES, params.scope)) {
        return { error: { code: 'invalid_request', message: 'scope must be "user" or "tenant".' } };
      }
      return { scopes: [DATA_SCOPES[params.scope]] };
    }
    return { scopes: [] };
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
      case 'graph.request':
        return graphParamsProblem(params);
      case 'appdata.get':
        return dataKeyProblem(params.key);
      case 'appdata.getMany':
        return dataKeysProblem(params.keys);
      case 'appdata.set':
        return dataKeyProblem(params.key) || dataValueProblem(params.value) || preconditionProblem(params, true);
      case 'appdata.delete':
        return dataKeyProblem(params.key) || preconditionProblem(params, false);
      case 'appdata.list':
        return dataListProblem(params);
      case ERROR_METHOD:
        return errorReportProblem(params);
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

  /** A graph.request handler's answer as the app gets it: Rante Graph's status, and its JSON body or file. */
  function graphResult(result) {
    if (!isObject(result) || typeof result.status !== 'number' || Math.floor(result.status) !== result.status ||
        result.status < 100 || result.status > 599) {
      throw hostError('host_error', 'The host could not complete the Rante Graph request.');
    }
    var out = { status: result.status };
    if (result.body !== undefined) out.body = result.body;
    if (result.file !== undefined) {
      var file = result.file;
      if (!isObject(file) || !isArrayBuffer(file.data) || typeof file.name !== 'string' || typeof file.type !== 'string') {
        throw hostError('host_error', 'The host could not complete the Rante Graph request.');
      }
      out.file = { name: file.name, type: file.type, data: file.data };
    }
    return out;
  }

  function dataItem(item) {
    if (!isObject(item) || typeof item.key !== 'string' || typeof item.etag !== 'string') {
      throw hostError('host_error', 'The host could not read the app storage.');
    }
    return { key: item.key, value: item.value === undefined ? null : item.value, etag: item.etag, updatedAt: String(item.updatedAt || '') };
  }

  function dataEntry(entry) {
    if (!isObject(entry) || typeof entry.key !== 'string' || typeof entry.etag !== 'string') {
      throw hostError('host_error', 'The host could not read the app storage.');
    }
    return {
      key: entry.key,
      etag: entry.etag,
      bytes: typeof entry.bytes === 'number' ? entry.bytes : 0,
      updatedAt: String(entry.updatedAt || '')
    };
  }

  function dataUsage(usage) {
    function count(value) {
      return typeof value === 'number' && value >= 0 ? value : 0;
    }
    return isObject(usage)
      ? { bytes: count(usage.bytes), keys: count(usage.keys), maxBytes: count(usage.maxBytes), maxKeys: count(usage.maxKeys) }
      : undefined;
  }

  /**
   * An appdata.* handler's answer as the app gets it: only the fields of the protocol leave the host (never who wrote
   * an item, for example), and usage only for the scopes the tenant granted.
   */
  function dataResult(method, result, granted) {
    var items = isObject(result) && Array.isArray(result.items) ? result.items : [];
    switch (method) {
      case 'appdata.get':
        return result === null || result === undefined ? null : dataItem(result);
      case 'appdata.getMany':
        return { items: items.map(dataItem) };
      case 'appdata.set':
        if (!isObject(result) || typeof result.etag !== 'string') throw hostError('host_error', 'The host could not write the app storage.');
        return { etag: result.etag, updatedAt: String(result.updatedAt || '') };
      case 'appdata.list':
        return { items: items.map(dataEntry), cursor: isObject(result) && typeof result.cursor === 'string' && result.cursor ? result.cursor : null };
      case 'appdata.usage': {
        var out = {};
        var tenant = dataUsage(isObject(result) ? result.tenant : undefined);
        var user = dataUsage(isObject(result) ? result.user : undefined);
        if (tenant && granted.indexOf(DATA_SCOPES.tenant) >= 0) out.tenant = tenant;
        if (user && granted.indexOf(DATA_SCOPES.user) >= 0) out.user = user;
        return out;
      }
      default:
        return {};
    }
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

    var capabilities = FRAME_METHODS.concat([ERROR_METHOD], HANDLED_METHODS.filter(function (m) { return typeof handlers[m] === 'function'; }));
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

    function respond(target, id, result, error, transfer) {
      if (target !== port) return; // the connection was replaced meanwhile
      var message = error ? { id: id, error: error } : { id: id, result: result === undefined ? {} : result };
      try {
        target.postMessage(message, transfer || []);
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
      var need = requestScopes(method, params);
      if (need.error) {
        respond(current, id, null, need.error);
        return;
      }
      if (need.scopes.length && !need.scopes.some(function (s) { return granted.indexOf(s) >= 0; })) {
        emit('rejected', { method: method, reason: 'permission_denied' });
        respond(current, id, null, { code: 'permission_denied', message: 'The app does not have the "' + need.scopes.join('" or "') + '" permission.' });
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
      if (method === ERROR_METHOD) {
        // { ok: true } whatever the handler does with the report: the app learns nothing from the answer.
        var onReport = handlers[ERROR_METHOD];
        if (typeof onReport === 'function') {
          var report = errorReportOf(params);
          var reportContext = { app: { id: app.id, version: app.version }, permissions: granted.slice() };
          Promise.resolve()
            .then(function () { return onReport(report, reportContext); })
            .catch(function () {});
        }
        respond(current, id, { ok: true });
        return;
      }
      var handler = HANDLED_METHODS.indexOf(method) >= 0 ? handlers[method] : null;
      if (typeof handler !== 'function') {
        respond(current, id, null, {
          code: 'not_supported',
          message: method === 'graph.request' ? NO_GRAPH_BACKEND : 'This Rante host does not support "' + method + '".'
        });
        return;
      }
      var context = { app: { id: app.id, version: app.version }, permissions: granted.slice() };
      Promise.resolve()
        .then(function () { return handler(params, context); })
        .then(function (result) {
          var transfer = [];
          if (method === 'context.get') result = filterContext(result, granted, { locale: locale, theme: theme });
          else if (method === 'auth.getToken') {
            if (!isObject(result) || typeof result.token !== 'string' || typeof result.expiresOn !== 'number') {
              throw hostError('host_error', 'The host could not issue a token.');
            }
            result = { token: result.token, expiresOn: result.expiresOn };
          } else if (method === 'graph.request') {
            result = graphResult(result);
            // A download's bytes move to the app instead of being copied.
            if (result.file) transfer.push(result.file.data);
          } else if (method.indexOf('appdata.') === 0) result = dataResult(method, result, granted);
          else result = {};
          respond(current, id, result, null, transfer);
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

  /** An etag: the 8 bytes of a revision number, big-endian, in base64url without padding (11 characters). */
  function etagOf(revision) {
    var bytes = [0, 0, 0, 0, 0, 0, 0, 0];
    for (var i = 7; i >= 0 && revision > 0; i--) {
      bytes[i] = revision % 256;
      revision = Math.floor(revision / 256);
    }
    return base64url(bytes);
  }

  /** A list cursor: the page's last key, in base64url. Apps treat it as opaque. */
  function encodeCursor(key) {
    var bytes = [];
    for (var i = 0; i < key.length; i++) bytes.push(key.charCodeAt(i));
    return base64url(bytes);
  }

  /** The key a cursor stands for, or null when it is not a cursor this store gave. */
  function decodeCursor(cursor) {
    if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,300}$/.test(cursor)) return null;
    var key = String.fromCharCode.apply(null, fromBase64url(cursor));
    return dataKeyProblem(key) ? null : key;
  }

  /**
   * App storage in memory, for developing and testing an app outside Rante: handlers for appdata.* that keep the data
   * of each AppId in this page, with the limits, preconditions and admin/ rule of Rante's own store. Nothing is kept
   * when the page closes. Pass the handlers to createBridge or createBundleBridge with the appdata.* permissions.
   * @param {object} [options] see rante-host.d.ts
   */
  function createMemoryAppData(options) {
    options = isObject(options) ? options : {};
    var limits = {};
    Object.keys(APPDATA_LIMITS).forEach(function (name) { limits[name] = APPDATA_LIMITS[name]; });
    if (isObject(options.limits)) {
      QUOTA_LIMITS.forEach(function (name) {
        var value = options.limits[name];
        if (typeof value === 'number' && value >= 0) limits[name] = Math.min(value, APPDATA_LIMITS[name]);
      });
    }
    Object.freeze(limits);
    var currentUser = typeof options.userId === 'function' ? options.userId : function () {
      return typeof options.userId === 'string' && options.userId ? options.userId : 'developer';
    };
    var isTenantAdmin = typeof options.tenantAdmin === 'function' ? options.tenantAdmin : function () {
      return options.tenantAdmin === true;
    };
    var now = typeof options.now === 'function' ? options.now : Date.now;
    var installations = new Map();
    var revision = 0;

    function emptySpace() {
      return { items: new Map(), bytes: 0, keys: 0 };
    }

    /** One installation per AppId: the tenant scope, a user scope per person, and the bytes of both. */
    function installationOf(context) {
      var appId = context && isObject(context.app) && typeof context.app.id === 'string' ? context.app.id.toLowerCase() : '';
      var found = installations.get(appId);
      if (!found) {
        found = { bytes: 0, tenant: emptySpace(), users: new Map() };
        installations.set(appId, found);
      }
      return found;
    }

    function spaceOf(installation, scope) {
      if (scope === 'tenant') return installation.tenant;
      var userId = String(currentUser());
      var found = installation.users.get(userId);
      if (!found) {
        found = emptySpace();
        installation.users.set(userId, found);
      }
      return found;
    }

    /** The handlers can be called without a bridge, so they check their params as the bridge does. */
    function check(method, params) {
      var problem = !isObject(params) ? 'params must be an object.'
        : typeof params.scope !== 'string' || !has(DATA_SCOPES, params.scope) ? 'scope must be "user" or "tenant".'
          : paramsProblem(method, params);
      if (problem) throw hostError('invalid_request', problem);
    }

    function item(entry) {
      return { key: entry.key, value: JSON.parse(entry.json), etag: entry.etag, updatedAt: entry.updatedAt };
    }

    function refuseAdminKey(scope, key) {
      if (scope === 'tenant' && key.indexOf('admin/') === 0 && !isTenantAdmin()) {
        throw hostError('permission_denied', 'Only a tenant administrator can change keys that start with "admin/" in the tenant scope.');
      }
    }

    function refuseStale(entry, params) {
      if (params.ifNoneMatch === '*' && entry) throw hostError('conflict', 'The key already has a value.');
      if (params.ifMatch !== undefined && (!entry || entry.etag !== params.ifMatch)) {
        throw hostError('conflict', entry ? 'The item changed since that etag was read.' : 'The key has no value any more.');
      }
    }

    var handlers = {
      'appdata.get': function (params, context) {
        check('appdata.get', params);
        var entry = spaceOf(installationOf(context), params.scope).items.get(params.key);
        return entry ? item(entry) : null;
      },
      'appdata.getMany': function (params, context) {
        check('appdata.getMany', params);
        var space = spaceOf(installationOf(context), params.scope);
        var seen = new Set();
        var items = [];
        params.keys.forEach(function (key) {
          var entry = space.items.get(key);
          if (entry && !seen.has(key)) items.push(item(entry));
          seen.add(key);
        });
        return { items: items };
      },
      'appdata.set': function (params, context) {
        check('appdata.set', params);
        refuseAdminKey(params.scope, params.key);
        var installation = installationOf(context);
        var space = spaceOf(installation, params.scope);
        var old = space.items.get(params.key);
        refuseStale(old, params);
        var json = JSON.stringify(params.value);
        var bytes = utf8Length(json);
        var addedBytes = bytes - (old ? old.bytes : 0);
        var addedKeys = old ? 0 : 1;
        var tenant = params.scope === 'tenant';
        if (addedKeys > 0 && space.keys + addedKeys > (tenant ? limits.tenantKeys : limits.userKeys)) {
          throw hostError('quota_exceeded', 'The ' + params.scope + ' scope of this app\'s storage has no room for another key.');
        }
        if (addedBytes > 0 && space.bytes + addedBytes > (tenant ? limits.tenantBytes : limits.userBytes)) {
          throw hostError('quota_exceeded', 'The ' + params.scope + ' scope of this app\'s storage is full.');
        }
        if (addedBytes > 0 && installation.bytes + addedBytes > limits.installationBytes) {
          throw hostError('quota_exceeded', 'This app\'s storage is full.');
        }
        revision += 1;
        var entry = { key: params.key, json: json, bytes: bytes, etag: etagOf(revision), updatedAt: new Date(now()).toISOString() };
        space.items.set(params.key, entry);
        space.bytes += addedBytes;
        space.keys += addedKeys;
        installation.bytes += addedBytes;
        return { etag: entry.etag, updatedAt: entry.updatedAt };
      },
      'appdata.delete': function (params, context) {
        check('appdata.delete', params);
        refuseAdminKey(params.scope, params.key);
        var installation = installationOf(context);
        var space = spaceOf(installation, params.scope);
        var old = space.items.get(params.key);
        refuseStale(old, params);
        if (old) {
          space.items.delete(params.key);
          space.bytes -= old.bytes;
          space.keys -= 1;
          installation.bytes -= old.bytes;
        }
        return {};
      },
      'appdata.list': function (params, context) {
        check('appdata.list', params);
        var after = null;
        if (params.cursor !== undefined && params.cursor !== null) {
          after = decodeCursor(params.cursor);
          if (after === null) throw hostError('invalid_request', 'cursor is not a cursor this store gave.');
        }
        var prefix = params.prefix || '';
        var take = params.limit || limits.listPage;
        var space = spaceOf(installationOf(context), params.scope);
        // Key order is ordinal (keys are ASCII), as in Rante's store.
        var keys = Array.from(space.items.keys()).filter(function (key) {
          return key.indexOf(prefix) === 0 && (after === null || key > after);
        }).sort();
        var page = keys.slice(0, take).map(function (key) {
          var entry = space.items.get(key);
          return { key: key, etag: entry.etag, bytes: entry.bytes, updatedAt: entry.updatedAt };
        });
        // A full page has a cursor, as Rante's store answers; the next page may be empty.
        return { items: page, cursor: page.length === take ? encodeCursor(page[page.length - 1].key) : null };
      },
      'appdata.usage': function (params, context) {
        var installation = installationOf(context);
        var user = spaceOf(installation, 'user');
        return {
          tenant: { bytes: installation.tenant.bytes, keys: installation.tenant.keys, maxBytes: limits.tenantBytes, maxKeys: limits.tenantKeys },
          user: { bytes: user.bytes, keys: user.keys, maxBytes: limits.userBytes, maxKeys: limits.userKeys }
        };
      }
    };

    return {
      handlers: handlers,
      limits: limits,
      clear: function () {
        installations = new Map();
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
    GRAPH_ROUTES: GRAPH_ROUTES,
    APPDATA_LIMITS: APPDATA_LIMITS,
    GALLERY_HOST_SUFFIX: GALLERY_HOST_SUFFIX,
    createBridge: createBridge,
    createBundleBridge: createBundleBridge,
    createMemoryAppData: createMemoryAppData,
    bundleFrameTarget: bundleFrameTarget,
    galleryOrigin: galleryOrigin,
    frameAttributes: frameAttributes,
    internals: {
      filterContext: filterContext,
      paramsProblem: paramsProblem,
      galleryLabel: galleryLabel,
      graphPathProblem: graphPathProblem,
      graphScope: graphScope,
      requestScopes: requestScopes,
      etagOf: etagOf
    }
  };
});
