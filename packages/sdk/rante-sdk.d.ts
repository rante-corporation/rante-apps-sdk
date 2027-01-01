// Type definitions for @rante/sdk 0.4.0 (rante-sdk.js).

export type RantePermission =
  | 'user.read'
  | 'user.email'
  | 'tenant.read'
  | 'auth.token'
  | 'notifications'
  | 'navigation'
  | 'clipboard.write'
  | 'graph:me.read'
  | 'graph:users.read'
  | 'graph:groups.read'
  | 'graph:departments.read'
  | 'graph:legalentities.read'
  | 'graph:drive.read'
  | 'graph:drive.write'
  | 'appdata.user'
  | 'appdata.tenant';

/** A host's error codes; any code the protocol does not define reaches the app as 'host_error'. */
export type RanteErrorCode =
  | 'not_in_host'
  | 'not_connected'
  | 'timeout'
  | 'permission_denied'
  | 'not_supported'
  | 'invalid_request'
  | 'rate_limited'
  | 'unavailable'
  | 'host_error'
  | 'conflict'
  | 'quota_exceeded';

export declare class RanteError extends Error {
  readonly name: 'RanteError';
  readonly code: RanteErrorCode | string;
  constructor(code: string, message: string);
}

export interface RanteInitOptions {
  /** Your app's Application (client) ID. The host refuses the connection when it frames a different app. */
  appId?: string;
  /** How long to wait for the host, in milliseconds. Default 10000. */
  timeoutMs?: number;
  /** Tell the host the app has loaded as soon as it connects (default true). Pass false and call ready() later. */
  ready?: boolean;
  /** Report the page height to the host whenever it changes (default false). */
  autoResize?: boolean;
  /** The host pages allowed to talk to the app. Default ['https://portal.rante.com']. */
  hostOrigins?: string[];
  /**
   * Report uncaught errors and unhandled promise rejections to Rante, as reportError does with handled: false (default
   * true; only when the host supports error reports). Pass false to report only what your code passes to reportError.
   */
  reportErrors?: boolean;
}

export interface RanteHostInfo {
  protocol: number;
  host: { name: string; version?: string };
  app: { id?: string; version?: string };
  /** The permissions the tenant's admin granted to this app. */
  permissions: string[];
  /** The methods this host answers (for example 'auth.getToken'). */
  capabilities: string[];
  locale: string;
  theme: 'light' | 'dark';
}

export interface RanteUser {
  id?: string;
  displayName?: string;
  /** Present only with the 'user.email' permission. */
  email?: string;
}

export interface RanteTenant {
  id?: string;
  name?: string;
}

export interface RanteContext {
  locale: string;
  theme: 'light' | 'dark';
  /** Present with 'user.read' (id, displayName) and/or 'user.email' (email). */
  user?: RanteUser;
  /** Present with 'tenant.read'. */
  tenant?: RanteTenant;
}

export interface RanteAccessToken {
  /** A JWT issued by login.rante.com for your app (aud = your app's client ID). Validate it on your server. */
  token: string;
  /** When the token expires, in milliseconds since 1970-01-01 UTC. */
  expiresOn: number;
}

export interface RanteEvents {
  'theme.changed': { theme: 'light' | 'dark' };
  'context.changed': Record<string, never>;
}

/** A JSON value: what Rante.data stores and what a Rante Graph body is. */
export type RanteJson = null | boolean | number | string | RanteJson[] | { [key: string]: RanteJson };

/** A file that comes from (download) or goes to (upload) Rante Graph. */
export interface RanteFile {
  name: string;
  type: string;
  data: ArrayBuffer;
}

/** Rante Graph's answer. A status outside 200-299 is an answer too, not an error: check ok or status. */
export interface RanteGraphResponse<T = any> {
  status: number;
  /** status is 200 to 299. */
  ok: boolean;
  /** The JSON body of the answer, when it has one. */
  body?: T;
  /** The file of a download. */
  file?: RanteFile;
}

export interface RanteGraphOptions {
  /** Query parameters, such as { $top: 20 }. The path itself has no "?". At most 50. */
  query?: Record<string, string | number | boolean>;
  /** Default 15000 (60000 for download and upload). */
  timeoutMs?: number;
}

export interface RanteUploadOptions extends RanteGraphOptions {
  /** The file name; default file.name (a File). Needed for a Blob, an ArrayBuffer or a typed array. */
  name?: string;
  /** The media type; default file.type, else 'application/octet-stream'. */
  type?: string;
}

/**
 * Rante Graph through the host, as the person using the app, in their tenant. A path is relative to
 * /v1.0/tenants/{tenant}, for example '/me' or '/users'; its first segment decides the permission it needs. For a
 * guest (someone from another company, signed in to the tenant) every call fails with 'permission_denied'.
 */
export interface RanteGraph {
  get<T = any>(path: string, options?: RanteGraphOptions): Promise<RanteGraphResponse<T>>;
  post<T = any>(path: string, body?: RanteJson, options?: RanteGraphOptions): Promise<RanteGraphResponse<T>>;
  patch<T = any>(path: string, body?: RanteJson, options?: RanteGraphOptions): Promise<RanteGraphResponse<T>>;
  put<T = any>(path: string, body?: RanteJson, options?: RanteGraphOptions): Promise<RanteGraphResponse<T>>;
  delete<T = any>(path: string, options?: RanteGraphOptions): Promise<RanteGraphResponse<T>>;
  /** A GET whose answer is a file (response.file). At most 20 MiB. */
  download(path: string, options?: RanteGraphOptions): Promise<RanteGraphResponse>;
  /** A POST that sends a file (at most 20 MiB) and no JSON body. The SDK sends a copy of the bytes. */
  upload<T = any>(path: string, file: Blob | ArrayBuffer | ArrayBufferView, options?: RanteUploadOptions): Promise<RanteGraphResponse<T>>;
}

/** 'user': the data of the person using the app (appdata.user). 'tenant': shared by everyone in the company (appdata.tenant). */
export type RanteDataScope = 'user' | 'tenant';

export interface RanteDataItem<T = RanteJson> {
  key: string;
  value: T;
  /** Changes on every write; pass it as ifMatch to write only if nobody changed the item since. */
  etag: string;
  /** When the item was last written (ISO 8601, UTC). */
  updatedAt: string;
}

export interface RanteDataEntry {
  key: string;
  etag: string;
  /** The size of the value as JSON, in UTF-8 bytes. */
  bytes: number;
  updatedAt: string;
}

export interface RanteDataPage {
  items: RanteDataEntry[];
  /** Pass it as cursor for the next page; null when there are no more. */
  cursor: string | null;
}

export interface RanteDataUsageScope {
  bytes: number;
  keys: number;
  maxBytes: number;
  maxKeys: number;
}

export interface RanteDataUsage {
  /** With 'appdata.tenant'. */
  tenant?: RanteDataUsageScope;
  /** With 'appdata.user': the person using the app. */
  user?: RanteDataUsageScope;
}

/**
 * The app's own storage at Rante. A key is 1 to 200 characters of A-Z a-z 0-9 . _ : / - (no "/" at the start and no
 * "//"); a value is JSON of at most 64 KiB. In the tenant scope, keys that start with "admin/" can be changed only by a
 * tenant administrator. Bundle apps have no browser storage; use this instead.
 */
export interface RanteData {
  /** The item, or null when the key has no value. */
  get<T = RanteJson>(scope: RanteDataScope, key: string): Promise<RanteDataItem<T> | null>;
  /** The items of up to 50 keys that have a value. */
  getMany<T = RanteJson>(scope: RanteDataScope, keys: string[]): Promise<Array<RanteDataItem<T>>>;
  /**
   * Writes a value. ifMatch: only if the item still has that etag; ifNoneMatch '*': only if the key has no value. When
   * that does not hold, the promise rejects with 'conflict'; when the scope is full, with 'quota_exceeded'.
   */
  set(scope: RanteDataScope, key: string, value: RanteJson, options?: { ifMatch?: string; ifNoneMatch?: '*' }):
    Promise<{ etag: string; updatedAt: string }>;
  /** Deletes a value; a key without one is fine. ifMatch: only if the item still has that etag ('conflict' otherwise). */
  delete(scope: RanteDataScope, key: string, options?: { ifMatch?: string }): Promise<void>;
  /** The keys in key order, up to limit (at most and by default 100) a page. */
  list(scope: RanteDataScope, options?: { prefix?: string; cursor?: string | null; limit?: number }): Promise<RanteDataPage>;
  /** How much of each granted scope the app uses. Needs 'appdata.user' or 'appdata.tenant'. */
  usage(): Promise<RanteDataUsage>;
}

export interface RanteReportErrorOptions {
  /** Your own code for the error, such as 'save-failed': 1 to 64 of a-z 0-9 _ . - (any other value is left out). */
  code?: string;
  /** Whether your code caught the error (default true). Errors the SDK catches by itself are sent with false. */
  handled?: boolean;
}

export interface RanteRequestOptions {
  timeoutMs?: number;
  /** Objects (such as an ArrayBuffer) to transfer to the host instead of copying them. */
  transfer?: Transferable[];
}

export interface RanteClient {
  /**
   * Connects to the Rante host. Call it once, before anything else; later calls return the same promise. In a bundle
   * app, the hello carries the ?rante_frame= token of the address the page was loaded from (read when the SDK loaded).
   */
  init(options?: RanteInitOptions): Promise<RanteHostInfo>;
  isConnected(): boolean;
  getHostInfo(): RanteHostInfo | null;
  hasPermission(scope: RantePermission | string): boolean;
  supports(method: string): boolean;
  getContext(): Promise<RanteContext>;
  /** Needs 'user.read'. */
  getUser(): Promise<RanteUser>;
  /** Needs 'tenant.read'. */
  getTenant(): Promise<RanteTenant>;
  /** Needs 'auth.token'. Tokens are cached until a minute before they expire. */
  getAccessToken(options?: { forceRefresh?: boolean }): Promise<RanteAccessToken>;
  /** Needs 'notifications'. */
  notify(message: string, options?: { kind?: 'info' | 'success' | 'warning' | 'error' }): Promise<void>;
  /** Needs 'navigation'. target 'blank' opens a new tab (default); 'self' opens a Rante page in place. */
  openUrl(url: string, options?: { target?: 'blank' | 'self' }): Promise<void>;
  /** Rante Graph through the host. Needs the graph: permission of each path. */
  readonly graph: RanteGraph;
  /** The app's own storage. Needs 'appdata.user' and/or 'appdata.tenant'. */
  readonly data: RanteData;
  /**
   * Reports an error to Rante, which shows the app's publisher how often it happens (counts only, never who). It sends
   * the error's name (error.name, or the type of a thrown value that has none), options.code, whether it was handled,
   * and up to 5 file:line:column frames of the app's own files from error.stack. Never the message or any other text.
   * Needs no permission. Resolves once the host has the report; never rejects. Sends nothing when the host does not
   * support error reports (supports('errors.report')), and at most 20 reports a minute.
   */
  reportError(error: unknown, options?: RanteReportErrorOptions): Promise<void>;
  /** Tells the host the frame's height; measures the page when height is omitted. */
  resize(height?: number): Promise<void>;
  setTitle(title: string): Promise<void>;
  /** Tells the host the app has finished loading (when init was called with ready: false). */
  ready(): Promise<void>;
  on<K extends keyof RanteEvents>(event: K, handler: (data: RanteEvents[K]) => void): () => void;
  on(event: string, handler: (data: Record<string, unknown>) => void): () => void;
  off(event: string, handler: (data: any) => void): void;
  /** Sends a raw protocol request (see docs/protocol.md). */
  request<T = unknown>(method: string, params?: Record<string, unknown>, options?: RanteRequestOptions): Promise<T>;
  /** Closes the connection to the host. */
  disconnect(): void;
}

export interface RanteSdk extends RanteClient {
  readonly version: string;
  readonly PROTOCOL_VERSION: number;
  readonly RanteError: typeof RanteError;
  /** Creates a client bound to another window (for tests). */
  create(win: Window): RanteClient;
}

declare const Rante: RanteSdk;
export default Rante;

declare global {
  interface Window {
    Rante: RanteSdk;
  }
}
