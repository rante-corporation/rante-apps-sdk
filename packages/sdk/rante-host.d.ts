// Type definitions for the host bridge of @rante/sdk 0.2.0 (rante-host.js, import '@rante/sdk/host').

export interface RanteHostHandlerContext {
  app: { id?: string; version?: string };
  permissions: string[];
}

export interface RanteHostHandlers {
  /** Return the full context; the bridge removes what the granted permissions do not allow. */
  'context.get'?(params: Record<string, never>, ctx: RanteHostHandlerContext): unknown | Promise<unknown>;
  'auth.getToken'?(params: Record<string, unknown>, ctx: RanteHostHandlerContext):
    { token: string; expiresOn: number } | Promise<{ token: string; expiresOn: number }>;
  'notifications.show'?(params: { message: string; kind: 'info' | 'success' | 'warning' | 'error' }, ctx: RanteHostHandlerContext): unknown;
  'navigation.open'?(params: { url: string; target: 'blank' | 'self' }, ctx: RanteHostHandlerContext): unknown;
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
export declare function frameAttributes(app: { hosting: 'bundle' | 'external'; permissions?: string[] }): RanteFrameAttributes;
