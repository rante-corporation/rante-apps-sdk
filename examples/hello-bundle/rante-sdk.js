/*! Rante Apps SDK 0.4.0 - https://github.com/rante-corporation/rante-apps-sdk - MIT License
 * Talks to the Rante host page from inside an app's iframe, over postMessage and a private MessageChannel.
 * Plain ES2019, no dependencies, no build step. Protocol: docs/protocol.md.
 * A bundle app's page is opened with ?rante_frame=<token>; the SDK reads it when this file runs and sends it in its
 * hello, which is how Rante knows the page is the one it framed (docs/protocol.md, "Bundle apps").
 *
 *   const host = await Rante.init();              // connect to Rante (portal.rante.com)
 *   const user = await Rante.getUser();            // needs the "user.read" permission
 *   const tenant = await Rante.getTenant();        // needs "tenant.read"
 *   const { token } = await Rante.getAccessToken(); // needs "auth.token": send it to your API
 *   const me = await Rante.graph.get('/me');       // needs "graph:me.read": { status, ok, body }
 *   await Rante.data.set('user', 'settings', { compact: true }); // needs "appdata.user"
 *   Rante.on('theme.changed', (e) => applyTheme(e.theme));
 *   Rante.reportError(err, { code: 'save-failed' }); // its name, your code and file:line frames; never the message
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  var hasWindow = !!(root && root.document && typeof root.addEventListener === 'function');
  var instance = hasWindow ? api.create(root) : api.createUnavailable();
  instance.create = api.create;
  instance.version = api.version;
  instance.PROTOCOL_VERSION = api.PROTOCOL_VERSION;
  instance.RanteError = api.RanteError;
  instance.internals = api.internals;
  if (typeof module === 'object' && module && module.exports) {
    module.exports = instance;
  }
  if (hasWindow && !root.Rante) {
    root.Rante = instance;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '0.4.0';
  var PROTOCOL_VERSION = 1;
  var DEFAULT_HOST_ORIGINS = ['https://portal.rante.com'];
  var FRAME_PARAM = 'rante_frame';
  var HELLO_INTERVAL_MS = 250;
  var DEFAULT_CONNECT_TIMEOUT_MS = 10000;
  var DEFAULT_REQUEST_TIMEOUT_MS = 15000;
  var TOKEN_REQUEST_TIMEOUT_MS = 60000;
  var FILE_REQUEST_TIMEOUT_MS = 60000;
  var TOKEN_REFRESH_MARGIN_MS = 60000;
  var METHOD_NAME = /^[a-z][a-zA-Z]*(\.[a-z][a-zA-Z]*)+$/;
  var HOST_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/;
  var DEV_HOST_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
  var NOTIFICATION_KINDS = ['info', 'success', 'warning', 'error'];
  /** The error codes a host answers with (docs/protocol.md). The SDK reports any other code as host_error. */
  var HOST_ERROR_CODES = ['permission_denied', 'not_supported', 'invalid_request', 'rate_limited', 'unavailable',
    'host_error', 'conflict', 'quota_exceeded'];

  /**
   * Rante Graph through the host (graph.request). A path is relative to /v1.0/tenants/{tenant}, and its first segment
   * decides the permission it needs: [for GET, for the other methods]; a person's departments (/me/departments,
   * /users/{id}/departments) need graph:departments.read. The host checks the same table, and Rante checks again on its
   * own servers.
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
  var GRAPH_PATH_MAX = 2048;
  var GRAPH_BODY_MAX_BYTES = 262144;   // 256 KiB of JSON, as UTF-8
  var GRAPH_FILE_MAX_BYTES = 20971520; // 20 MiB

  /** App storage (appdata.*): the permission of each scope, and the limits Rante's store applies. */
  var DATA_SCOPES = { user: 'appdata.user', tenant: 'appdata.tenant' };
  var DATA_KEY = /^[A-Za-z0-9._:\/-]{1,200}$/;
  var DATA_PREFIX = /^[A-Za-z0-9._:\/-]{0,200}$/;
  var DATA_VALUE_MAX_BYTES = 65536;    // 64 KiB of JSON, as UTF-8
  var DATA_GET_MANY_MAX = 50;
  var DATA_LIST_MAX = 100;

  /**
   * Error reports (errors.report): an error's name, the app's own code, whether the app handled it, and up to 5
   * file:line frames of the app's own files. Never the message or any other text of the error.
   */
  var ERROR_METHOD = 'errors.report';
  var ERROR_NAME = /^[A-Za-z_$][A-Za-z0-9_$.]{0,63}/; // the longest start of a name that Rante accepts
  var ERROR_CODE = /^[a-z0-9_.-]{1,64}$/;
  var FRAME_PATH = /^[A-Za-z0-9._~\/-]{1,256}$/;
  var FRAME_NUMBER_MAX = 10000000;
  var ERROR_FRAMES_MAX = 5;
  var ERROR_REPORTS_PER_MINUTE = 20;
  var STACK_LINES_MAX = 100;
  var STACK_LINE_MAX = 2048;
  /** V8 (Chrome, Edge): "    at name (url:line:column)" or "    at url:line:column", after a "Name: message" line. */
  var V8_FRAME = /^\s*at\s+(?:.*\()?(\S+):(\d+):(\d+)\)?\s*$/;
  /** SpiderMonkey (Firefox) and JavaScriptCore (Safari): "name@url:line:column" or "@url:line:column". */
  var AT_SIGN_FRAME = /^\s*(?:[^@]*@)?(\S+):(\d+):(\d+)\s*$/;
  /** A version folder, for when the host did not say which version it opened. */
  var VERSION_SEGMENT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

  class RanteError extends Error {
    constructor(code, message) {
      super(message);
      this.name = 'RanteError';
      this.code = code;
    }
  }

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function has(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  function isArrayBuffer(value) {
    return Object.prototype.toString.call(value) === '[object ArrayBuffer]';
  }

  function stringArray(value) {
    if (!Array.isArray(value)) return [];
    var out = [];
    for (var i = 0; i < value.length; i++) {
      if (typeof value[i] === 'string' && out.indexOf(value[i]) < 0) out.push(value[i]);
    }
    return out;
  }

  function text(value, max) {
    return typeof value === 'string' ? value.slice(0, max) : undefined;
  }

  /** An invalid_request error with the message, or null when there is no message. */
  function invalid(message) {
    return message ? new RanteError('invalid_request', message) : null;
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

  function randomId(win) {
    var bytes = new Uint8Array(16);
    var cryptoApi = win && win.crypto;
    if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
      cryptoApi.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    var hex = '';
    for (var j = 0; j < bytes.length; j++) hex += (bytes[j] < 16 ? '0' : '') + bytes[j].toString(16);
    return hex;
  }

  function normalizeHostOrigins(origins) {
    if (origins === undefined) return DEFAULT_HOST_ORIGINS.slice();
    if (!Array.isArray(origins) || origins.length === 0) {
      throw new RanteError('invalid_request', 'hostOrigins must be a non-empty array of origins.');
    }
    var out = [];
    for (var i = 0; i < origins.length; i++) {
      var o = origins[i];
      if (typeof o !== 'string' || !(HOST_ORIGIN.test(o) || DEV_HOST_ORIGIN.test(o))) {
        throw new RanteError('invalid_request', 'Not a host origin: ' + String(o) +
          '. Use https://host[:port] (or http://localhost:port while developing).');
      }
      if (out.indexOf(o) < 0) out.push(o);
    }
    return out;
  }

  /**
   * The frame token in a page address's query (location.search): the value of its first rante_frame parameter, decoded
   * the way URLSearchParams decodes it, or undefined when there is none or it is empty. Rante opens a bundle app's page
   * at https://{app}.gallerycdn.rante.com/{version}/{entryPoint}?rante_frame=<token> and accepts the app's hello only
   * with that token; external apps have none.
   */
  function readFrameToken(search) {
    if (typeof search !== 'string' || search.length === 0 || typeof URLSearchParams !== 'function') return undefined;
    var value;
    try {
      value = new URLSearchParams(search).get(FRAME_PARAM);
    } catch (err) {
      return undefined;
    }
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }

  /** Reads the connect message into a plain, well-typed object. */
  function readConnectInfo(data) {
    var host = isObject(data.host) ? data.host : {};
    var app = isObject(data.app) ? data.app : {};
    return {
      protocol: typeof data.protocol === 'number' ? data.protocol : PROTOCOL_VERSION,
      host: { name: text(host.name, 50) || 'rante', version: text(host.version, 50) },
      app: { id: text(app.id, 64), version: text(app.version, 64) },
      permissions: stringArray(data.permissions),
      capabilities: stringArray(data.capabilities),
      locale: text(data.locale, 35) || 'en-US',
      theme: data.theme === 'dark' ? 'dark' : 'light'
    };
  }

  /** A host's error as a RanteError. A code the protocol does not define (from a newer host, say) is host_error. */
  function toError(error) {
    if (!isObject(error)) return new RanteError('host_error', 'The Rante host returned an error.');
    var code = text(error.code, 50);
    return new RanteError(HOST_ERROR_CODES.indexOf(code) >= 0 ? code : 'host_error',
      text(error.message, 500) || 'The Rante host returned an error.');
  }

  function documentHeight(win) {
    var doc = win.document;
    if (!doc || !doc.documentElement) return 0;
    var el = doc.documentElement;
    var body = doc.body;
    return Math.ceil(Math.max(el.scrollHeight || 0, el.offsetHeight || 0, body ? body.scrollHeight || 0 : 0));
  }

  function optionsProblem(options) {
    return options === undefined || options === null || isObject(options) ? null : 'options must be an object.';
  }

  /**
   * Why a Rante Graph path cannot be sent, or null. A path is relative to /v1.0/tenants/{tenant}: the host adds the
   * tenant of the person's session, and nothing in the path may step out of it.
   */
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
      return 'The file needs a name of 1 to 255 characters without "/", "\\" or control characters ' +
        '(pass options.name for a Blob or an ArrayBuffer).';
    }
    if (typeof type !== 'string' || !/^[\x20-\x7e]{1,255}$/.test(type)) {
      return 'The file\'s type must be a media type such as "text/plain".';
    }
    return null;
  }

  /**
   * An upload's file as { name, type, data }, where data is a new ArrayBuffer that the SDK transfers to the host. The
   * caller's own Blob, ArrayBuffer or typed array is left as it is.
   */
  function readUploadFile(file, options) {
    var name = typeof options.name === 'string' ? options.name : file && typeof file.name === 'string' ? file.name : '';
    var type = typeof options.type === 'string' ? options.type
      : file && typeof file.type === 'string' && file.type ? file.type : 'application/octet-stream';
    var problem = fileProblem(name, type);
    if (problem) return Promise.reject(invalid(problem));
    var tooLarge = function (size) {
      return invalid('The file is ' + size + ' bytes; the limit is ' + GRAPH_FILE_MAX_BYTES + ' (20 MiB).');
    };
    var data;
    if (isArrayBuffer(file)) {
      if (file.byteLength > GRAPH_FILE_MAX_BYTES) return Promise.reject(tooLarge(file.byteLength));
      data = Promise.resolve(file.slice(0));
    } else if (typeof ArrayBuffer.isView === 'function' && ArrayBuffer.isView(file)) {
      if (file.byteLength > GRAPH_FILE_MAX_BYTES) return Promise.reject(tooLarge(file.byteLength));
      data = Promise.resolve(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
    } else if (file && typeof file.arrayBuffer === 'function' && typeof file.size === 'number') {
      if (file.size > GRAPH_FILE_MAX_BYTES) return Promise.reject(tooLarge(file.size));
      data = Promise.resolve().then(function () { return file.arrayBuffer(); });
    } else {
      return Promise.reject(invalid('file must be a Blob, a File, an ArrayBuffer or a typed array.'));
    }
    return data.then(function (buffer) {
      if (!isArrayBuffer(buffer)) throw invalid('The file could not be read.');
      return { name: name, type: type, data: buffer };
    });
  }

  function readGraphResponse(result) {
    if (!isObject(result) || typeof result.status !== 'number') {
      throw new RanteError('host_error', 'The Rante host returned an invalid Rante Graph answer.');
    }
    var out = { status: result.status, ok: result.status >= 200 && result.status < 300 };
    if (result.body !== undefined) out.body = result.body;
    if (isObject(result.file) && isArrayBuffer(result.file.data)) {
      out.file = {
        name: typeof result.file.name === 'string' ? result.file.name : '',
        type: typeof result.file.type === 'string' && result.file.type ? result.file.type : 'application/octet-stream',
        data: result.file.data
      };
    }
    return out;
  }

  function dataKeyProblem(key) {
    if (typeof key !== 'string' || !DATA_KEY.test(key) || key.charAt(0) === '/' || key.indexOf('//') >= 0) {
      return 'A key is 1 to 200 characters of A-Z, a-z, 0-9, ".", "_", ":", "/" and "-", with no "/" at the start ' +
        'and no "//".';
    }
    return null;
  }

  function dataKeysProblem(keys) {
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > DATA_GET_MANY_MAX) {
      return 'keys must be an array of 1 to ' + DATA_GET_MANY_MAX + ' keys.';
    }
    for (var i = 0; i < keys.length; i++) {
      var problem = dataKeyProblem(keys[i]);
      if (problem) return problem;
    }
    return null;
  }

  /** ifMatch (set and delete) and ifNoneMatch (set only). */
  function preconditionProblem(options, forSet) {
    if (options.ifMatch !== undefined &&
        (typeof options.ifMatch !== 'string' || options.ifMatch.length === 0 || options.ifMatch.length > 64)) {
      return 'ifMatch must be the etag of the item, from get, getMany, list or set.';
    }
    if (options.ifNoneMatch !== undefined && (!forSet || options.ifNoneMatch !== '*')) {
      return forSet ? 'ifNoneMatch can only be "*": write only when the key has no value yet.' : 'delete takes no ifNoneMatch.';
    }
    if (options.ifMatch !== undefined && options.ifNoneMatch !== undefined) return 'Use ifMatch or ifNoneMatch, not both.';
    return null;
  }

  function dataListProblem(options) {
    if (options.prefix !== undefined &&
        (typeof options.prefix !== 'string' || !DATA_PREFIX.test(options.prefix) || options.prefix.charAt(0) === '/')) {
      return 'prefix must be the start of a key: up to 200 of the characters a key may have, with no "/" at the start.';
    }
    if (options.cursor !== undefined && options.cursor !== null &&
        (typeof options.cursor !== 'string' || options.cursor.length === 0 || options.cursor.length > 1024)) {
      return 'cursor must be the cursor of the previous page.';
    }
    if (options.limit !== undefined && (typeof options.limit !== 'number' || Math.floor(options.limit) !== options.limit ||
        options.limit < 1 || options.limit > DATA_LIST_MAX)) {
      return 'limit must be a whole number from 1 to ' + DATA_LIST_MAX + '.';
    }
    return null;
  }

  function readDataItem(item) {
    if (!isObject(item) || typeof item.key !== 'string' || typeof item.etag !== 'string') return null;
    return {
      key: item.key,
      value: item.value === undefined ? null : item.value,
      etag: item.etag,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : ''
    };
  }

  function readDataEntry(entry) {
    if (!isObject(entry) || typeof entry.key !== 'string' || typeof entry.etag !== 'string') return null;
    return {
      key: entry.key,
      etag: entry.etag,
      bytes: typeof entry.bytes === 'number' ? entry.bytes : 0,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : ''
    };
  }

  function readUsage(usage) {
    function count(value) {
      return typeof value === 'number' && value >= 0 ? value : 0;
    }
    return { bytes: count(usage.bytes), keys: count(usage.keys), maxBytes: count(usage.maxBytes), maxKeys: count(usage.maxKeys) };
  }

  function itemsOf(result) {
    return isObject(result) && Array.isArray(result.items) ? result.items : [];
  }

  /**
   * An error's name for a report: error.name, or the type of a thrown value without one ('string', 'undefined'), cut
   * at the first character Rante does not accept; 'Error' when nothing is left.
   */
  function errorName(error) {
    var name;
    try {
      name = error !== null && typeof error === 'object' && typeof error.name === 'string' ? error.name : typeof error;
    } catch (err) {
      name = '';
    }
    var match = ERROR_NAME.exec(name);
    return match ? match[0] : 'Error';
  }

  function errorStack(error) {
    try {
      var stack = error !== null && typeof error === 'object' ? error.stack : undefined;
      return typeof stack === 'string' ? stack : '';
    } catch (err) {
      return '';
    }
  }

  /**
   * One frame of a report, or null when it is not in the app's own files. where.origin is the page's own origin
   * (location.origin: the gallery origin of a bundle app, the entry point's origin of an external app); only addresses
   * on it count. The path drops the leading /{version}/ folder (where.version, the version the host opened, or a
   * version-like folder when the host did not say), the query and the hash.
   */
  function errorFrame(address, line, column, where) {
    line = Number(line);
    column = Number(column);
    if (!(Math.floor(line) === line && line >= 0 && line <= FRAME_NUMBER_MAX) ||
        !(Math.floor(column) === column && column >= 0 && column <= FRAME_NUMBER_MAX)) {
      return null;
    }
    if (typeof address !== 'string' || typeof URL !== 'function' || !isObject(where) ||
        typeof where.origin !== 'string' || !/^https?:\/\/[^\/]+$/.test(where.origin)) {
      return null;
    }
    var url;
    try {
      url = new URL(address);
    } catch (err) {
      return null;
    }
    if (url.origin !== where.origin) return null;
    var path = url.pathname;
    var end = path.indexOf('/', 1);
    if (end > 1) {
      var folder = path.slice(1, end);
      var version = typeof where.version === 'string' && where.version ? where.version : null;
      if (version ? folder === version : VERSION_SEGMENT.test(folder)) path = path.slice(end + 1);
    }
    return FRAME_PATH.test(path) ? { path: path, line: line, column: column } : null;
  }

  /** The first 5 frames of the app's own files in a stack, as V8, SpiderMonkey and JavaScriptCore write it. */
  function stackFrames(stack, where) {
    var frames = [];
    if (typeof stack !== 'string' || stack.length === 0) return frames;
    var lines = stack.split('\n', STACK_LINES_MAX);
    // V8 starts with "Name: message", which is never read: only its "at" lines are frames.
    var v8 = lines.some(function (line) { return /^\s*at\s/.test(line); });
    for (var i = 0; i < lines.length && frames.length < ERROR_FRAMES_MAX; i++) {
      if (lines[i].length > STACK_LINE_MAX) continue;
      var match = (v8 ? V8_FRAME : AT_SIGN_FRAME).exec(lines[i]);
      var frame = match ? errorFrame(match[1], match[2], match[3], where) : null;
      if (frame) frames.push(frame);
    }
    return frames;
  }

  /**
   * The params of an errors.report request: { name, code?, handled, frames }, and nothing else of the error (never its
   * message). options: reportError's { code, handled }. where: { origin, version }, see errorFrame. place: the
   * { address, line, column } of a window error event, the frame when the stack has none (a thrown string).
   */
  function errorReport(error, options, where, place) {
    options = isObject(options) ? options : {};
    var report = { name: errorName(error) };
    if (typeof options.code === 'string' && ERROR_CODE.test(options.code)) report.code = options.code;
    report.handled = options.handled !== false;
    var frames = stackFrames(errorStack(error), where);
    if (frames.length === 0 && isObject(place)) {
      var frame = errorFrame(place.address, place.line, place.column, where);
      if (frame) frames.push(frame);
    }
    report.frames = frames;
    return report;
  }

  /**
   * Creates an SDK client bound to a window. In a browser the global `Rante` is already such a client; create() exists
   * for tests and for unusual set-ups.
   */
  function create(win) {
    // Read now (for the global Rante: when this file runs), before app code can rewrite the address with
    // history.replaceState; the hello of every init() then carries the token of the address Rante loaded.
    var frameToken;
    try {
      frameToken = win && win.location ? readFrameToken(win.location.search) : undefined;
    } catch (err) {
      frameToken = undefined;
    }
    var state = {
      status: 'idle',          // idle -> connecting -> connected | failed
      initPromise: null,
      port: null,
      info: null,
      hostOrigin: null,
      nextId: 1,
      pending: {},
      listeners: {},
      tokenCache: null,
      resize: null,
      errorCapture: null,     // the window listeners of init({ reportErrors })
      errorWindowStart: 0,
      errorCount: 0
    };

    function emit(event, data) {
      var list = state.listeners[event];
      if (!list) return;
      list.slice().forEach(function (handler) {
        try {
          handler(data);
        } catch (err) {
          if (win.console && typeof win.console.error === 'function') win.console.error(err);
        }
      });
    }

    function onPortMessage(event) {
      var msg = event && event.data;
      if (!isObject(msg)) return;
      if (typeof msg.id === 'number') {
        var pending = state.pending[msg.id];
        if (!pending) return;
        delete state.pending[msg.id];
        win.clearTimeout(pending.timer);
        if (msg.error !== undefined) pending.reject(toError(msg.error));
        else pending.resolve(msg.result === undefined ? {} : msg.result);
        return;
      }
      if (typeof msg.event === 'string') {
        if (msg.event === 'theme.changed' && isObject(msg.data) && state.info) {
          state.info.theme = msg.data.theme === 'dark' ? 'dark' : 'light';
        }
        emit(msg.event, isObject(msg.data) ? msg.data : {});
      }
    }

    function init(options) {
      if (state.initPromise) return state.initPromise;
      options = options || {};
      var hostOrigins;
      try {
        hostOrigins = normalizeHostOrigins(options.hostOrigins);
      } catch (err) {
        return Promise.reject(err);
      }
      if (!win.parent || win.parent === win) {
        return Promise.reject(new RanteError('not_in_host',
          'This page is not running inside Rante. Open the app from My apps in the Rante Portal.'));
      }
      var timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_CONNECT_TIMEOUT_MS;
      var nonce = randomId(win);
      state.status = 'connecting';

      state.initPromise = new Promise(function (resolve, reject) {
        var helloTimer = null;
        var timeoutTimer = null;

        function cleanup() {
          win.removeEventListener('message', onMessage);
          if (helloTimer !== null) win.clearInterval(helloTimer);
          if (timeoutTimer !== null) win.clearTimeout(timeoutTimer);
        }

        function onMessage(event) {
          if (!event || event.source !== win.parent) return;
          if (hostOrigins.indexOf(event.origin) < 0) return;
          var data = event.data;
          if (!isObject(data) || data.rante !== PROTOCOL_VERSION || data.type !== 'connect' || data.nonce !== nonce) return;
          var port = event.ports && event.ports[0];
          if (!port) return;
          cleanup();
          state.port = port;
          state.hostOrigin = event.origin;
          state.info = readConnectInfo(data);
          state.status = 'connected';
          port.onmessage = onPortMessage;
          if (options.ready !== false) {
            request('frame.ready', {}).catch(function () {});
          }
          if (options.autoResize) startAutoResize();
          if (options.reportErrors !== false && supportsErrorReports()) startErrorCapture();
          resolve(getHostInfo());
        }

        function sayHello() {
          var hello = { rante: PROTOCOL_VERSION, type: 'hello', sdk: VERSION, nonce: nonce };
          if (typeof options.appId === 'string') hello.appId = options.appId;
          if (frameToken !== undefined) hello.frame = frameToken;
          for (var i = 0; i < hostOrigins.length; i++) {
            try {
              win.parent.postMessage(hello, hostOrigins[i]);
            } catch (err) {
              // A parent on another origin silently drops the message; nothing else to do.
            }
          }
        }

        win.addEventListener('message', onMessage);
        sayHello();
        helloTimer = win.setInterval(sayHello, HELLO_INTERVAL_MS);
        timeoutTimer = win.setTimeout(function () {
          cleanup();
          state.status = 'failed';
          state.initPromise = null;
          reject(new RanteError('timeout', 'The Rante host did not answer within ' + timeoutMs + ' ms. ' +
            'Is the app opened from My apps in the Rante Portal?'));
        }, timeoutMs);
      });
      return state.initPromise;
    }

    function request(method, params, requestOptions) {
      if (state.status !== 'connected' || !state.port) {
        return Promise.reject(new RanteError('not_connected', 'Call Rante.init() and wait for it before calling the host.'));
      }
      if (typeof method !== 'string' || !METHOD_NAME.test(method)) {
        return Promise.reject(new RanteError('invalid_request', 'Not a method name: ' + String(method)));
      }
      var timeoutMs = requestOptions && typeof requestOptions.timeoutMs === 'number' ? requestOptions.timeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
      // Transferred objects (an upload's ArrayBuffer) move to the host instead of being copied.
      var transfer = requestOptions && Array.isArray(requestOptions.transfer) ? requestOptions.transfer : [];
      var id = state.nextId++;
      return new Promise(function (resolve, reject) {
        var timer = win.setTimeout(function () {
          delete state.pending[id];
          reject(new RanteError('timeout', 'The Rante host did not answer "' + method + '" within ' + timeoutMs + ' ms.'));
        }, timeoutMs);
        state.pending[id] = { resolve: resolve, reject: reject, timer: timer };
        try {
          state.port.postMessage({ id: id, method: method, params: params === undefined ? {} : params }, transfer);
        } catch (err) {
          delete state.pending[id];
          win.clearTimeout(timer);
          reject(new RanteError('invalid_request', 'The request could not be sent: ' + (err && err.message ? err.message : err)));
        }
      });
    }

    function notConnected() {
      return new RanteError('not_connected', 'Call Rante.init() and wait for it before calling the host.');
    }

    function requirePermission(scope) {
      if (state.status !== 'connected') return notConnected();
      if (state.info.permissions.indexOf(scope) < 0) {
        return new RanteError('permission_denied', 'This app does not have the "' + scope + '" permission. ' +
          'Add it to "permissions" in manifest.json; the tenant\'s admin approves it when installing the app.');
      }
      return null;
    }

    function getHostInfo() {
      if (!state.info) return null;
      return {
        protocol: state.info.protocol,
        host: { name: state.info.host.name, version: state.info.host.version },
        app: { id: state.info.app.id, version: state.info.app.version },
        permissions: state.info.permissions.slice(),
        capabilities: state.info.capabilities.slice(),
        locale: state.info.locale,
        theme: state.info.theme
      };
    }

    function getContext() {
      return request('context.get', {}).then(function (ctx) {
        ctx = isObject(ctx) ? ctx : {};
        var out = { locale: text(ctx.locale, 35) || state.info.locale, theme: ctx.theme === 'dark' ? 'dark' : 'light' };
        if (isObject(ctx.user)) {
          out.user = { id: text(ctx.user.id, 64), displayName: text(ctx.user.displayName, 256) };
          if (typeof ctx.user.email === 'string') out.user.email = text(ctx.user.email, 320);
        }
        if (isObject(ctx.tenant)) out.tenant = { id: text(ctx.tenant.id, 64), name: text(ctx.tenant.name, 256) };
        return out;
      });
    }

    function getUser() {
      var denied = requirePermission('user.read');
      if (denied) return Promise.reject(denied);
      return getContext().then(function (ctx) {
        if (!ctx.user) throw new RanteError('unavailable', 'The Rante host did not return the signed-in user.');
        return ctx.user;
      });
    }

    function getTenant() {
      var denied = requirePermission('tenant.read');
      if (denied) return Promise.reject(denied);
      return getContext().then(function (ctx) {
        if (!ctx.tenant) throw new RanteError('unavailable', 'The Rante host did not return the active tenant.');
        return ctx.tenant;
      });
    }

    function getAccessToken(tokenOptions) {
      var denied = requirePermission('auth.token');
      if (denied) return Promise.reject(denied);
      var force = !!(tokenOptions && tokenOptions.forceRefresh);
      var cached = state.tokenCache;
      if (!force && cached && cached.expiresOn - TOKEN_REFRESH_MARGIN_MS > Date.now()) {
        return Promise.resolve({ token: cached.token, expiresOn: cached.expiresOn });
      }
      return request('auth.getToken', {}, { timeoutMs: TOKEN_REQUEST_TIMEOUT_MS }).then(function (result) {
        if (!isObject(result) || typeof result.token !== 'string' || typeof result.expiresOn !== 'number') {
          throw new RanteError('host_error', 'The Rante host returned an invalid token response.');
        }
        state.tokenCache = { token: result.token, expiresOn: result.expiresOn };
        return { token: result.token, expiresOn: result.expiresOn };
      });
    }

    function notify(message, notifyOptions) {
      var denied = requirePermission('notifications');
      if (denied) return Promise.reject(denied);
      var kind = notifyOptions && notifyOptions.kind ? notifyOptions.kind : 'info';
      if (typeof message !== 'string' || message.length === 0 || message.length > 500) {
        return Promise.reject(new RanteError('invalid_request', 'A notification is a string of 1 to 500 characters.'));
      }
      if (NOTIFICATION_KINDS.indexOf(kind) < 0) {
        return Promise.reject(new RanteError('invalid_request', 'kind must be one of ' + NOTIFICATION_KINDS.join(', ') + '.'));
      }
      return request('notifications.show', { message: message, kind: kind }).then(function () {});
    }

    function openUrl(url, openOptions) {
      var denied = requirePermission('navigation');
      if (denied) return Promise.reject(denied);
      var target = openOptions && openOptions.target ? openOptions.target : 'blank';
      if (typeof url !== 'string' || !/^https:\/\//.test(url) || url.length > 2048) {
        return Promise.reject(new RanteError('invalid_request', 'url must be an https:// address of at most 2048 characters.'));
      }
      if (target !== 'blank' && target !== 'self') {
        return Promise.reject(new RanteError('invalid_request', 'target must be "blank" (a new tab) or "self" (a Rante page).'));
      }
      return request('navigation.open', { url: url, target: target }).then(function () {});
    }

    // ---- Rante Graph (graph.request) ----

    /** Checks a Graph call before anything is sent: the connection, the path and, for routes the SDK knows, the permission. */
    function graphCheck(method, path, options) {
      if (state.status !== 'connected') return notConnected();
      var problem = invalid(optionsProblem(options) || graphPathProblem(path) || graphQueryProblem(options ? options.query : undefined));
      if (problem) return problem;
      var scope = graphScope(method, path);
      // A path the SDK does not know still goes to the host, which answers not_supported unless it can call it.
      return scope ? requirePermission(scope) : null;
    }

    /**
     * Sends one graph.request. body is JSON (POST, PUT and PATCH); file is { name, type, data } with a buffer the SDK
     * owns and transfers (POST, without a body).
     */
    function graphSend(method, path, body, file, graphOptions, defaultTimeoutMs) {
      var options = graphOptions === undefined || graphOptions === null ? {} : graphOptions;
      var denied = graphCheck(method, path, options);
      if (denied) return Promise.reject(denied);
      var params = { method: method, path: path };
      if (options.query !== undefined) params.query = options.query;
      if (body !== undefined) {
        var json = toJson(body);
        if (json === undefined) return Promise.reject(invalid('body must be a JSON value (not undefined, a function or a value with cycles).'));
        var size = utf8Length(json);
        if (size > GRAPH_BODY_MAX_BYTES) {
          return Promise.reject(invalid('body is ' + size + ' bytes as JSON; the limit is ' + GRAPH_BODY_MAX_BYTES + ' (256 KiB).'));
        }
        params.body = JSON.parse(json);
      }
      if (file) params.file = file;
      var timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : defaultTimeoutMs;
      return request('graph.request', params, { timeoutMs: timeoutMs, transfer: file ? [file.data] : [] }).then(readGraphResponse);
    }

    /** A file upload is a POST that carries the file and no JSON body. */
    function graphUpload(path, file, uploadOptions) {
      var options = uploadOptions === undefined || uploadOptions === null ? {} : uploadOptions;
      var denied = graphCheck('POST', path, options);
      if (denied) return Promise.reject(denied);
      return readUploadFile(file, options).then(function (read) {
        return graphSend('POST', path, undefined, read, { query: options.query, timeoutMs: options.timeoutMs }, FILE_REQUEST_TIMEOUT_MS);
      });
    }

    var graph = {
      get: function (path, options) { return graphSend('GET', path, undefined, null, options, DEFAULT_REQUEST_TIMEOUT_MS); },
      post: function (path, body, options) { return graphSend('POST', path, body, null, options, DEFAULT_REQUEST_TIMEOUT_MS); },
      patch: function (path, body, options) { return graphSend('PATCH', path, body, null, options, DEFAULT_REQUEST_TIMEOUT_MS); },
      put: function (path, body, options) { return graphSend('PUT', path, body, null, options, DEFAULT_REQUEST_TIMEOUT_MS); },
      delete: function (path, options) { return graphSend('DELETE', path, undefined, null, options, DEFAULT_REQUEST_TIMEOUT_MS); },
      download: function (path, options) { return graphSend('GET', path, undefined, null, options, FILE_REQUEST_TIMEOUT_MS); },
      upload: graphUpload
    };

    // ---- App storage (appdata.*) ----

    /** Checks an app storage call before anything is sent: the connection, the scope and its permission. */
    function dataCheck(scope) {
      if (state.status !== 'connected') return notConnected();
      if (typeof scope !== 'string' || !has(DATA_SCOPES, scope)) {
        return invalid('scope must be "user" (the data of the person using the app) or "tenant" (shared by everyone ' +
          'in the company who uses it).');
      }
      return requirePermission(DATA_SCOPES[scope]);
    }

    function dataGet(scope, key) {
      var problem = dataCheck(scope) || invalid(dataKeyProblem(key));
      if (problem) return Promise.reject(problem);
      return request('appdata.get', { scope: scope, key: key }).then(readDataItem);
    }

    function dataGetMany(scope, keys) {
      var problem = dataCheck(scope) || invalid(dataKeysProblem(keys));
      if (problem) return Promise.reject(problem);
      return request('appdata.getMany', { scope: scope, keys: keys.slice() }).then(function (result) {
        return itemsOf(result).map(readDataItem).filter(Boolean);
      });
    }

    function dataSet(scope, key, value, setOptions) {
      var options = setOptions === undefined || setOptions === null ? {} : setOptions;
      var problem = dataCheck(scope) || invalid(dataKeyProblem(key) || optionsProblem(setOptions) || preconditionProblem(options, true));
      if (problem) return Promise.reject(problem);
      var json = toJson(value);
      if (json === undefined) return Promise.reject(invalid('value must be a JSON value (not undefined, a function or a value with cycles).'));
      var size = utf8Length(json);
      if (size > DATA_VALUE_MAX_BYTES) {
        return Promise.reject(invalid('value is ' + size + ' bytes as JSON; the limit is ' + DATA_VALUE_MAX_BYTES + ' (64 KiB).'));
      }
      // What is sent is what Rante stores and get returns: the value as JSON (dates become strings, and so on).
      var params = { scope: scope, key: key, value: JSON.parse(json) };
      if (options.ifMatch !== undefined) params.ifMatch = options.ifMatch;
      if (options.ifNoneMatch !== undefined) params.ifNoneMatch = options.ifNoneMatch;
      return request('appdata.set', params).then(function (result) {
        if (!isObject(result) || typeof result.etag !== 'string') {
          throw new RanteError('host_error', 'The Rante host returned an invalid app storage answer.');
        }
        return { etag: result.etag, updatedAt: typeof result.updatedAt === 'string' ? result.updatedAt : '' };
      });
    }

    function dataDelete(scope, key, deleteOptions) {
      var options = deleteOptions === undefined || deleteOptions === null ? {} : deleteOptions;
      var problem = dataCheck(scope) || invalid(dataKeyProblem(key) || optionsProblem(deleteOptions) || preconditionProblem(options, false));
      if (problem) return Promise.reject(problem);
      var params = { scope: scope, key: key };
      if (options.ifMatch !== undefined) params.ifMatch = options.ifMatch;
      return request('appdata.delete', params).then(function () {});
    }

    function dataList(scope, listOptions) {
      var options = listOptions === undefined || listOptions === null ? {} : listOptions;
      var problem = dataCheck(scope) || invalid(optionsProblem(listOptions) || dataListProblem(options));
      if (problem) return Promise.reject(problem);
      var params = { scope: scope };
      if (options.prefix !== undefined) params.prefix = options.prefix;
      if (options.cursor !== undefined && options.cursor !== null) params.cursor = options.cursor;
      if (options.limit !== undefined) params.limit = options.limit;
      return request('appdata.list', params).then(function (result) {
        return {
          items: itemsOf(result).map(readDataEntry).filter(Boolean),
          cursor: isObject(result) && typeof result.cursor === 'string' && result.cursor ? result.cursor : null
        };
      });
    }

    function dataUsage() {
      if (state.status !== 'connected') return Promise.reject(notConnected());
      var granted = state.info.permissions;
      if (granted.indexOf(DATA_SCOPES.user) < 0 && granted.indexOf(DATA_SCOPES.tenant) < 0) {
        return Promise.reject(new RanteError('permission_denied', 'This app has neither the "appdata.user" nor the ' +
          '"appdata.tenant" permission. Add one to "permissions" in manifest.json; the tenant\'s admin approves it when ' +
          'installing the app.'));
      }
      return request('appdata.usage', {}).then(function (result) {
        var out = {};
        if (isObject(result) && isObject(result.tenant)) out.tenant = readUsage(result.tenant);
        if (isObject(result) && isObject(result.user)) out.user = readUsage(result.user);
        return out;
      });
    }

    var data = {
      get: dataGet,
      getMany: dataGetMany,
      set: dataSet,
      delete: dataDelete,
      list: dataList,
      usage: dataUsage
    };

    // ---- The frame ----

    function resize(height) {
      var h = typeof height === 'number' ? height : documentHeight(win);
      if (!(h >= 0) || h > 100000) return Promise.reject(new RanteError('invalid_request', 'height must be between 0 and 100000 pixels.'));
      return request('frame.resize', { height: Math.ceil(h) }).then(function () {});
    }

    function setTitle(title) {
      if (typeof title !== 'string' || title.length > 100) {
        return Promise.reject(new RanteError('invalid_request', 'A title is a string of at most 100 characters.'));
      }
      return request('frame.setTitle', { title: title }).then(function () {});
    }

    function ready() {
      return request('frame.ready', {}).then(function () {});
    }

    function startAutoResize() {
      if (state.resize || typeof win.ResizeObserver !== 'function' || !win.document || !win.document.documentElement) return;
      var last = -1;
      var scheduled = null;
      var observer = new win.ResizeObserver(function () {
        if (scheduled !== null) return;
        scheduled = win.setTimeout(function () {
          scheduled = null;
          var h = documentHeight(win);
          if (h !== last) {
            last = h;
            resize(h).catch(function () {});
          }
        }, 100);
      });
      observer.observe(win.document.documentElement);
      state.resize = observer;
    }

    // ---- Error reports (errors.report) ----

    function supportsErrorReports() {
      return state.status === 'connected' && !!state.info && state.info.capabilities.indexOf(ERROR_METHOD) >= 0;
    }

    /** At most 20 reports a minute leave the app, so an error in a loop cannot use up the host's request rate. */
    function takeErrorReport() {
      var t = Date.now();
      if (!(t - state.errorWindowStart < 60000)) {
        state.errorWindowStart = t;
        state.errorCount = 0;
      }
      state.errorCount++;
      return state.errorCount <= ERROR_REPORTS_PER_MINUTE;
    }

    function pageOrigin() {
      try {
        return win.location && typeof win.location.origin === 'string' ? win.location.origin : null;
      } catch (err) {
        return null;
      }
    }

    /** Never throws and never rejects: reporting an error must not cause another one. */
    function sendErrorReport(error, reportOptions, place) {
      try {
        if (!supportsErrorReports() || !takeErrorReport()) return Promise.resolve();
        var params = errorReport(error, reportOptions, { origin: pageOrigin(), version: state.info.app.version }, place);
        return request(ERROR_METHOD, params).then(function () {}, function () {});
      } catch (err) {
        return Promise.resolve();
      }
    }

    function reportError(error, reportOptions) {
      return sendErrorReport(error, reportOptions, null);
    }

    /** Uncaught errors and unhandled promise rejections, reported with handled: false. */
    function startErrorCapture() {
      if (state.errorCapture) return;
      var capture = {
        error: function (event) {
          try {
            if (!event) return;
            var place = typeof event.filename === 'string' && event.filename
              ? { address: event.filename, line: event.lineno, column: event.colno } : null;
            sendErrorReport(event.error, { handled: false }, place);
          } catch (err) {
            // A listener that throws would raise another error event.
          }
        },
        rejection: function (event) {
          try {
            sendErrorReport(event ? event.reason : undefined, { handled: false }, null);
          } catch (err) {
            // as above
          }
        }
      };
      win.addEventListener('error', capture.error);
      win.addEventListener('unhandledrejection', capture.rejection);
      state.errorCapture = capture;
    }

    function stopErrorCapture() {
      if (!state.errorCapture) return;
      win.removeEventListener('error', state.errorCapture.error);
      win.removeEventListener('unhandledrejection', state.errorCapture.rejection);
      state.errorCapture = null;
    }

    function on(event, handler) {
      if (typeof event !== 'string' || typeof handler !== 'function') throw new TypeError('on(event, handler) needs a name and a function.');
      (state.listeners[event] = state.listeners[event] || []).push(handler);
      return function () {
        off(event, handler);
      };
    }

    function off(event, handler) {
      var list = state.listeners[event];
      if (!list) return;
      var i = list.indexOf(handler);
      if (i >= 0) list.splice(i, 1);
    }

    function disconnect() {
      if (state.resize) {
        state.resize.disconnect();
        state.resize = null;
      }
      stopErrorCapture();
      if (state.port) {
        state.port.onmessage = null;
        try {
          state.port.close();
        } catch (err) {
          // already closed
        }
      }
      Object.keys(state.pending).forEach(function (id) {
        var p = state.pending[id];
        win.clearTimeout(p.timer);
        p.reject(new RanteError('not_connected', 'Disconnected from the Rante host.'));
      });
      state.pending = {};
      state.port = null;
      state.status = 'idle';
      state.initPromise = null;
      state.tokenCache = null;
    }

    return {
      init: init,
      isConnected: function () { return state.status === 'connected'; },
      getHostInfo: getHostInfo,
      hasPermission: function (scope) { return !!state.info && state.info.permissions.indexOf(scope) >= 0; },
      supports: function (method) { return !!state.info && state.info.capabilities.indexOf(method) >= 0; },
      getContext: getContext,
      getUser: getUser,
      getTenant: getTenant,
      getAccessToken: getAccessToken,
      notify: notify,
      openUrl: openUrl,
      graph: graph,
      data: data,
      reportError: reportError,
      resize: resize,
      setTitle: setTitle,
      ready: ready,
      on: on,
      off: off,
      request: request,
      disconnect: disconnect
    };
  }

  /** The export outside a browser (for example under Node during server-side rendering). */
  function createUnavailable() {
    function unavailable() {
      return Promise.reject(new RanteError('not_in_host', 'The Rante SDK runs in a browser, inside Rante.'));
    }
    return {
      init: unavailable,
      isConnected: function () { return false; },
      getHostInfo: function () { return null; },
      hasPermission: function () { return false; },
      supports: function () { return false; },
      getContext: unavailable,
      getUser: unavailable,
      getTenant: unavailable,
      getAccessToken: unavailable,
      notify: unavailable,
      openUrl: unavailable,
      graph: { get: unavailable, post: unavailable, patch: unavailable, put: unavailable, delete: unavailable, download: unavailable, upload: unavailable },
      data: { get: unavailable, getMany: unavailable, set: unavailable, delete: unavailable, list: unavailable, usage: unavailable },
      reportError: function () { return Promise.resolve(); },
      resize: unavailable,
      setTitle: unavailable,
      ready: unavailable,
      on: function () { return function () {}; },
      off: function () {},
      request: unavailable,
      disconnect: function () {}
    };
  }

  return {
    version: VERSION,
    PROTOCOL_VERSION: PROTOCOL_VERSION,
    RanteError: RanteError,
    create: create,
    createUnavailable: createUnavailable,
    internals: {
      DEFAULT_HOST_ORIGINS: DEFAULT_HOST_ORIGINS,
      HELLO_INTERVAL_MS: HELLO_INTERVAL_MS,
      FRAME_PARAM: FRAME_PARAM,
      GRAPH_ROUTES: GRAPH_ROUTES,
      normalizeHostOrigins: normalizeHostOrigins,
      readFrameToken: readFrameToken,
      readConnectInfo: readConnectInfo,
      randomId: randomId,
      toError: toError,
      graphPathProblem: graphPathProblem,
      graphScope: graphScope,
      dataKeyProblem: dataKeyProblem,
      errorName: errorName,
      stackFrames: stackFrames,
      errorReport: errorReport
    }
  };
});
