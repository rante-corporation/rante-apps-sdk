// Type definitions for the host bridge of @rante/sdk 0.4.0 (rante-host.js, import '@rante/sdk/host').

export interface RanteHostHandlerContext {
  app: { id?: string; version?: string };
  permissions: string[];
}

type MaybePromise<T> = T | Promise<T>;

/** A file in graph.request: an upload's (params.file) or a download's (the result's file). */
export interface RanteHostFile {
  name: string;
  type: string;
  data: ArrayBuffer;
}

/** graph.request params, checked by the bridge (method, path, route, permission, body and file rules) before the handler runs. */
export interface RanteHostGraphParams {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Relative to /v1.0/tenants/{tenant}; the tenant is the host's (the person's session), never the app's. */
  path: string;
  query?: Record<string, string | number | boolean>;
  /** JSON, only with POST, PATCH or PUT. */
  body?: unknown;
  /** Only with POST, never with a body. */
  file?: RanteHostFile;
}

/** Rante Graph's answer: any status from 100 to 599 (not only 2xx), with its JSON body or a file. */
export interface RanteHostGraphResult {
  status: number;
  body?: unknown;
  file?: RanteHostFile;
}

export interface RanteHostDataItem {
  key: string;
  value: unknown;
  etag: string;
  updatedAt: string;
}

export interface RanteHostDataEntry {
  key: string;
  etag: string;
  bytes: number;
  updatedAt: string;
}

export interface RanteHostDataUsageScope {
  bytes: number;
  keys: number;
  maxBytes: number;
  maxKeys: number;
}

/** One frame of an error report: a file of the app's own origin, without the query or the hash. */
export interface RanteHostErrorFrame {
  /** 1 to 256 of A-Z a-z 0-9 . _ ~ / -: relative to the version folder for a bundle app, a path for an external app. */
  path: string;
  /** 0 to 10000000 */
  line: number;
  /** 0 to 10000000 */
  column: number;
}

/** errors.report, as the bridge checked it: a name or a code (or both), and never a message or other text. */
export interface RanteHostErrorReport {
  /** 1 to 64 of A-Z a-z 0-9 _ $ ., starting with a letter, '_' or '$'; such as 'TypeError'. */
  name?: string;
  /** The app's own code: 1 to 64 of a-z 0-9 _ . - */
  code?: string;
  /** false for an error nothing caught (the SDK reports those by itself). */
  handled: boolean;
  /** At most 5, the top of the stack first. */
  frames?: RanteHostErrorFrame[];
}

export interface RanteHostHandlers {
  /** Return the full context; the bridge removes what the granted permissions do not allow. */
  'context.get'?(params: Record<string, never>, ctx: RanteHostHandlerContext): unknown | Promise<unknown>;
  'auth.getToken'?(params: Record<string, unknown>, ctx: RanteHostHandlerContext):
    { token: string; expiresOn: number } | Promise<{ token: string; expiresOn: number }>;
  'notifications.show'?(params: { message: string; kind: 'info' | 'success' | 'warning' | 'error' }, ctx: RanteHostHandlerContext): unknown;
  'navigation.open'?(params: { url: string; target: 'blank' | 'self' }, ctx: RanteHostHandlerContext): unknown;
  /** Without it the bridge answers not_supported (no Rante backend). Throw { code: 'rate_limited' } and so on for relay refusals. */
  'graph.request'?(params: RanteHostGraphParams, ctx: RanteHostHandlerContext): MaybePromise<RanteHostGraphResult>;
  /** null when the key has no value. */
  'appdata.get'?(params: { scope: 'user' | 'tenant'; key: string }, ctx: RanteHostHandlerContext): MaybePromise<RanteHostDataItem | null>;
  'appdata.getMany'?(params: { scope: 'user' | 'tenant'; keys: string[] }, ctx: RanteHostHandlerContext):
    MaybePromise<{ items: RanteHostDataItem[] }>;
  /** Throw { code: 'conflict' } when ifMatch or ifNoneMatch does not hold, { code: 'quota_exceeded' } when full. */
  'appdata.set'?(params: { scope: 'user' | 'tenant'; key: string; value: unknown; ifMatch?: string; ifNoneMatch?: '*' },
    ctx: RanteHostHandlerContext): MaybePromise<{ etag: string; updatedAt: string }>;
  'appdata.delete'?(params: { scope: 'user' | 'tenant'; key: string; ifMatch?: string }, ctx: RanteHostHandlerContext): unknown;
  'appdata.list'?(params: { scope: 'user' | 'tenant'; prefix?: string; cursor?: string; limit?: number }, ctx: RanteHostHandlerContext):
    MaybePromise<{ items: RanteHostDataEntry[]; cursor: string | null }>;
  /** The bridge passes on only the scopes the tenant granted. */
  'appdata.usage'?(params: Record<string, never>, ctx: RanteHostHandlerContext):
    MaybePromise<{ tenant?: RanteHostDataUsageScope; user?: RanteHostDataUsageScope }>;
  /**
   * Receives each error report the bridge accepted. The bridge advertises errors.report with or without this handler,
   * and answers { ok: true } whatever it returns or throws.
   */
  'errors.report'?(report: RanteHostErrorReport, ctx: RanteHostHandlerContext): unknown;
}

/** The limits of Rante's app storage. Sizes are UTF-8 bytes of the value as JSON. */
export interface RanteAppDataLimits {
  /** 65536 */
  readonly valueBytes: number;
  /** 200 */
  readonly keyLength: number;
  /** 52428800 (50 MiB) */
  readonly tenantBytes: number;
  /** 20000 */
  readonly tenantKeys: number;
  /** 5242880 (5 MiB) for each person */
  readonly userBytes: number;
  /** 2000 for each person */
  readonly userKeys: number;
  /** 262144000 (250 MiB) for the whole installation */
  readonly installationBytes: number;
  /** 50 keys in one getMany */
  readonly getMany: number;
  /** 100 entries in one list page */
  readonly listPage: number;
}

export interface RanteMemoryAppDataOptions {
  /** The person using the app (default 'developer'); a function is asked on every call. */
  userId?: string | (() => string);
  /** Whether that person is a tenant administrator, who alone can change tenant keys that start with "admin/". Default false. */
  tenantAdmin?: boolean | (() => boolean);
  /** Lower quotas, to see how the app handles quota_exceeded. They can only be lowered. */
  limits?: Partial<Pick<RanteAppDataLimits, 'tenantBytes' | 'tenantKeys' | 'userBytes' | 'userKeys' | 'installationBytes'>>;
  now?(): number;
}

export interface RanteMemoryAppData {
  /** Pass them in a bridge's handlers. */
  handlers: Required<Pick<RanteHostHandlers,
    'appdata.get' | 'appdata.getMany' | 'appdata.set' | 'appdata.delete' | 'appdata.list' | 'appdata.usage'>>;
  limits: RanteAppDataLimits;
  /** Forgets every app's data. */
  clear(): void;
}

/**
 * 'rejected' details: { reason: 'app_mismatch', appId } (a hello for another app), { reason: 'frame_token' } (a bundle
 * hello without this frame load's token), or { method, reason: 'permission_denied' } (a request the tenant did not grant).
 */
export type RanteHostEvent = 'connected' | 'ready' | 'resize' | 'title' | 'rejected';

/** What both kinds of bridge take. */
export interface RanteHostBridgeCommonOptions {
  /** The host page's window. */
  window: Window;
  /** The app's iframe (or any object with a contentWindow). */
  frame: { contentWindow: Window | null };
  /** The permissions the tenant granted to the app. Requests needing anything else are refused. */
  permissions: string[];
  host?: { name: string; version?: string };
  locale?: string;
  theme?: 'light' | 'dark';
  handlers?: RanteHostHandlers;
  onEvent?(type: RanteHostEvent, detail: Record<string, unknown>): void;
  /** Requests per second before the bridge answers rate_limited. Default 20. */
  maxRequestsPerSecond?: number;
  MessageChannel?: typeof MessageChannel;
  now?(): number;
}

/** createBridge: an external app on its own origin. */
export interface RanteHostBridgeOptions extends RanteHostBridgeCommonOptions {
  /** The app's exact origin: the origin of the external app's entry point. */
  appOrigin: string;
  /** Accept http://localhost and http://127.0.0.1 origins (developer preview only). */
  allowDevelopmentOrigin?: boolean;
  app: { id: string; version?: string };
}

/** createBundleBridge: a bundle app served by the Rante Gallery, in an opaque origin. */
export interface RanteBundleBridgeOptions extends RanteHostBridgeCommonOptions {
  /** id: the AppId (a GUID), from which the gallery origin is computed; version: the version the frame loads. */
  app: { id: string; version: string };
  /**
   * The address the iframe loads for this frame load (bundleFrameTarget's src): the app's gallery origin, a path under
   * /{version}/, and a query of exactly rante_frame=<frameToken>. The bridge refuses any other address.
   */
  src: string;
  /** The frame token of this frame load. A hello counts only when its frame field equals it. */
  frameToken: string;
}

export interface RanteHostBridge {
  isConnected(): boolean;
  setTheme(theme: 'light' | 'dark'): boolean;
  notifyContextChanged(): boolean;
  dispose(): void;
}

export interface RanteBundleFrameRequest {
  /** The AppId (a GUID). The gallery origin is computed from it, never taken from frameUrl. */
  appId: string;
  /** The version to load: 1 to 64 of [0-9A-Za-z.+-], not "." or "..". */
  version: string;
  /** The address the app's server answer gave, https://{app}.gallerycdn.rante.com/{version}/{entry}?rante_frame=<token>. */
  frameUrl: string;
  /** The frame token the same answer gave. */
  frameToken: string;
  /** When the answer names an entry origin, it must be the gallery origin. */
  entryOrigin?: string | null;
}

export type RanteBundleFrameTarget =
  | { src: string; appOrigin: string; frameToken: string; problem?: undefined }
  | { problem: 'frame_url' | 'frame_origin' | 'frame_token' };

export interface RanteFrameAttributes {
  sandbox: string;
  allow: string;
  referrerpolicy: 'no-referrer' | 'strict-origin';
  loading: string;
}

export declare const version: string;
export declare const PROTOCOL_VERSION: number;
export declare const METHOD_SCOPES: Record<string, string>;
/** graph.request routes by first path segment: [the permission for GET, the permission for the other methods]. */
export declare const GRAPH_ROUTES: Readonly<Record<string, [string, string]>>;
export declare const APPDATA_LIMITS: RanteAppDataLimits;
/** 'gallerycdn.rante.com' */
export declare const GALLERY_HOST_SUFFIX: string;
/** Connects the host page to an external app's iframe (protocol version 1). */
export declare function createBridge(options: RanteHostBridgeOptions): RanteHostBridge;
/** Connects the host page to a bundle app's iframe for one frame load (the Bundle profile of protocol version 1). */
export declare function createBundleBridge(options: RanteBundleBridgeOptions): RanteHostBridge;
/** Checks the address a host is about to load for a bundle app. */
export declare function bundleFrameTarget(request: RanteBundleFrameRequest): RanteBundleFrameTarget;
/** https://{AppId as 32 lower-case hex digits}.gallerycdn.rante.com, or null when appId is not a GUID. */
export declare function galleryOrigin(appId: string): string | null;
/** appdata.* handlers that keep data in memory, with the limits and rules of Rante's own app storage. */
export declare function createMemoryAppData(options?: RanteMemoryAppDataOptions): RanteMemoryAppData;
export declare function frameAttributes(app: { hosting: 'bundle' | 'external'; permissions?: string[] }): RanteFrameAttributes;
