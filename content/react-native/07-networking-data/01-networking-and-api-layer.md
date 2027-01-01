---
title: Networking & the API Layer
summary: How fetch really works in React Native (a web API on top of XMLHttpRequest and a native networking module), and how to build a typed, testable API layer with timeouts, cancellation, retries, token refresh and a clear error model.
level: advanced
tags: [react-native, networking, fetch, axios, api-client, auth, retries, openapi, typescript]
checked: 2026-12-23
---

## Overview

"Why is the nut allergy not on the list for the school trip?" The parent is sure that they entered it and that the app said "Saved". They are right. The server log for that minute shows a 500.

```ts
async function saveAllergy(childId: string, allergy: string) {
  try {
    await fetch(`${API}/children/${childId}/allergy`, {
      method: 'PUT',
      body: JSON.stringify({ allergy }),
    });
    showToast('Saved');
  } catch {
    showToast('Could not save. Please try again.');
  }
}
```

`fetch` rejects when no response arrives or the call is aborted. A 500 is a response, so the `catch` block never runs, and nothing here looks at `response.ok`.

Senior interviews go on from there: why a request hangs forever on one platform, how you refresh a token when ten requests fail with 401 at once, which requests are safe to retry, and how errors are modelled so the UI can show the right thing.

React Native gives you the browser's networking APIs: `fetch`, `XMLHttpRequest`, `WebSocket`, `FormData`, `AbortController`, `Headers`, `URLSearchParams`. They look like the web, but native code does the work: `NSURLSession` on iOS and OkHttp on Android.

Three neighbours have their own topics: caching server data (TanStack Query and server state), races in effects (async patterns, cancellation and races), and certificate pinning and secrets (security).

> [!NOTE]
> **Coming from Flutter or iOS:** `fetch` plays the role of `URLSession.data(for:)` or Dart's `http.get`, and a typed API client with interceptors is the same idea as in Dio. The big difference: JSON is parsed on the single JavaScript thread that also runs your React components, so payload size has a direct cost in dropped frames.

## How it works under the hood

### From `fetch` to the native stack

React Native itself does not ship a native implementation of `fetch`. In core, the global `fetch` is a JavaScript polyfill (based on the `whatwg-fetch` package) built on top of React Native's own `XMLHttpRequest`. `XMLHttpRequest` in turn calls a native module, `Networking`, which performs the request with the platform's HTTP stack and sends progress and completion events back to JavaScript. (Expo is different: since SDK 56 it replaces the global `fetch` with its own natively implemented `expo/fetch`, see below. The diagram and the table describe core React Native.)

```mermaid
sequenceDiagram
  participant C as Component
  participant F as fetch polyfill
  participant X as XMLHttpRequest
  participant N as Networking module
  participant P as NSURLSession or OkHttp
  C->>F: fetch url with options
  F->>X: open, set headers, send body
  X->>N: sendRequest with id
  N->>P: start native request on a background thread
  P-->>N: response headers, data, completion
  N-->>X: events back to the JS thread
  X-->>F: onload with responseText
  F-->>C: Response, then json parses on the JS thread
```

Consequences you should be able to name in an interview:

| Fact | Why it matters |
| --- | --- |
| The actual I/O runs on native background threads | The network itself never blocks the JS thread. Waiting is free. |
| The body arrives in JavaScript as a whole string (or a blob handle) | `response.json()` runs `JSON.parse` on the JS thread. A 4 MB response can cost tens of milliseconds and drop frames on a mid-range Android phone. |
| `response.body` is not a readable stream in core React Native | You cannot read a response chunk by chunk with `getReader()` from the built-in `fetch`. Streaming (for example server-sent events or token-by-token responses) needs another path, see below. |
| `fetch` has no timeout option | A request that never answers can wait forever, on both platforms. On iOS React Native sets the request's `timeoutInterval` to 0, which turns off `NSURLSession`'s usual 60 seconds; on Android it creates its OkHttp client with the connect, read and write timeouts set to 0, which means none. Always set your own. |
| Cookies live in the native cookie store | They are stored and sent automatically, and those with an expiry date survive app restarts. There is no browser origin, so `credentials: 'same-origin'` has no real meaning. Logging out must clear cookies too. |
| HTTP/2, TLS, proxies, the system trust store | All handled by the native stack. HTTP/2 multiplexing and connection reuse are free. |
| Cleartext HTTP is blocked by default | iOS App Transport Security and Android's network security config (API 28+) reject `http://` URLs in release builds. Debug builds allow the Metro server. |

### `XMLHttpRequest` is still useful

Because `fetch` is built on it, `XMLHttpRequest` exposes things `fetch` does not:

- `xhr.timeout` with an `ontimeout` handler.
- `xhr.upload.onprogress` for upload progress, and `onprogress` for download progress.
- Incremental `responseText` during `onprogress` when `responseType` is `'text'`, which is the classic way to read server-sent events without a streaming `fetch`.

### Streaming and `expo/fetch`

If you need streaming you have three options:

1. **`expo/fetch`**: Expo ships a WinterCG-compliant `fetch` in the `expo` package, implemented natively, whose `Response.body` is a real `ReadableStream`, so `getReader()` works. Since SDK 56 it is also the global `fetch` in Expo apps (unless `EXPO_PUBLIC_USE_RN_FETCH=1` is set). You can import it explicitly (`import { fetch } from 'expo/fetch'`), also in bare React Native apps that install Expo modules. Two differences matter: an abort rejects with a `FetchError` whose name is not `AbortError`, and `{ uri, name, type }` file parts throw.
2. **`XMLHttpRequest` with `onprogress`**: read the growing `responseText` and keep a cursor. Works everywhere with no dependency.
3. **A dedicated library** such as `react-native-sse` for server-sent events, or a WebSocket.

Do not assume a library written for browsers or Node (an SDK that calls `response.body.getReader()`) will work with React Native's own `fetch`. Check, and swap the `fetch` it uses where it allows that.

> [!WARNING]
> `AbortSignal.timeout()`, `AbortSignal.any()` and `signal.reason` are in React Native core only since 0.87; older apps need a small helper (shown below) or a polyfill. Even with them, the error `fetch` rejects with does not tell you whether a timeout or the user aborted: look at the signals, not at the error's name.

### `FormData`, files and binary data

With React Native's own `fetch` and `XMLHttpRequest`, `FormData` accepts a file part as an object with `uri`, `name` and `type`, which the native side streams from disk. You never read the file into JavaScript memory:

```typescript
const form = new FormData();
form.append('avatar', { uri: localFileUri, name: 'avatar.jpg', type: 'image/jpeg' } as unknown as Blob);
```

The cast is only needed when your `FormData` type comes from the DOM types, which do not know this extension. Expo's `fetch` throws on such a part: there you append a `File` from `expo-file-system` (`form.append('avatar', new File(localFileUri))`). For downloads of large files, use a file-system API (`expo-file-system` or a background download library) that writes straight to disk, rather than `fetch` plus a base64 string, which doubles the memory and blocks the JS thread.

### Where errors come from

A `fetch` promise rejects only for **transport failures**: no connectivity, DNS failure, TLS failure, the request was aborted, or a timeout on the native side. An HTTP 404 or 500 **resolves** normally with `response.ok === false`. This is the single most common bug in junior code, and the reason every API layer needs its own error model.

The rejection itself is a `TypeError` with a message such as "Network request failed" (a `FetchError` with Expo's `fetch`), which tells you almost nothing. Classify by what you know: if your own signal is aborted, you cancelled it (or your timeout did), anything else is "network". Do not test only for `error.name === 'AbortError'`, because Expo's `fetch` uses another name. If you need finer detail (DNS versus TLS), it is only available on the native side.

### Layers of a production API client

```mermaid
flowchart TB
  UI["Screens and hooks"] --> Q["Server cache: TanStack Query or RTK Query"]
  Q --> R["Repositories: domain methods"]
  R --> C["API client: base URL, auth, errors, retries"]
  C --> T["Transport: fetch or axios"]
  T --> N["Native networking module"]
```

- **Transport**: `fetch` or axios. Swappable, and mocked in tests.
- **API client**: one place that adds the base URL, headers, the auth token, correlation IDs, timeouts, retries, token refresh, response validation and error mapping.
- **Repositories or endpoint modules**: typed functions such as `getRide(id)`, ideally generated from the backend's OpenAPI schema.
- **Server cache**: decides when to fetch, deduplicates identical requests, caches, refetches on focus and reconnect. Covered in the TanStack Query topic.
- **UI**: never calls `fetch` directly.

### `fetch` versus axios versus ky

| | `fetch` | axios (1.x) | ky |
| --- | --- | --- | --- |
| Size | Built in | Over 20 KB gzipped | About 4 KB |
| Underlying transport in RN | XHR polyfill (native module with Expo) | XHR adapter by default (fetch adapter available) | `fetch` |
| JSON | Manual `response.json()` | Automatic | `.json()` helper |
| Non-2xx | Resolves, check `ok` | Rejects with `AxiosError` | Rejects with `HTTPError` |
| Timeout | None, use `AbortController` | `timeout` option | `timeout` option |
| Interceptors | Write a wrapper | Request and response interceptors | `hooks` (`beforeRequest`, `afterResponse`, `beforeRetry`) |
| Retries | Write them | Plugin (`axios-retry`) | Built in, with `Retry-After` support |
| Upload progress | No (use XHR) | `onUploadProgress` | Not on the RN fetch path |

> [!SENIOR]
> The library choice matters less than having one client module the whole app goes through. I default to a thin wrapper over `fetch` (or ky) plus generated types, because it has no extra runtime and the same code runs on web. I choose axios when the team already knows it or needs upload progress without writing XHR code. What I refuse is "fetch called from 40 components", because then timeouts, auth and error handling are 40 different implementations.

### Authentication and token refresh

A typical mobile setup: a short-lived **access token** (minutes) sent as `Authorization: Bearer ...`, and a long-lived **refresh token** stored in secure storage (the Keychain or Keystore; see the storage topic). When the access token expires, the server returns 401, the client calls the refresh endpoint, stores the new tokens, and repeats the original request.

The hard part is concurrency. A home screen fires eight requests at once; all eight get 401. A naive interceptor refreshes eight times, and with **refresh token rotation** (each refresh invalidates the previous refresh token) seven of those refreshes fail and log the user out. The fix is a **single-flight refresh**: the first 401 starts the refresh and stores its promise; every other 401 awaits the same promise and then retries.

```mermaid
sequenceDiagram
  participant A as Request A
  participant B as Request B
  participant M as Refresh manager
  participant S as Auth server
  A->>M: 401, need new token
  M->>S: POST refresh, store the promise
  B->>M: 401, need new token
  M-->>B: same in-flight promise
  S-->>M: new access and refresh tokens
  M-->>A: token ready, retry A
  M-->>B: token ready, retry B
```

Other details worth saying: refresh proactively shortly before expiry when you know it (decode the `exp` claim), but keep the 401 path because clocks drift; never retry the refresh call itself when it is rejected with 400 or 401 (that means the session is over: sign out); let a request that failed with an old token use the newer one if a refresh has finished in the meantime; and mark retried requests so a second 401 does not loop.

### Retries, idempotency and backoff

Retry only what is safe and likely to succeed:

- **Safe**: `GET`, `HEAD`, `PUT` and `DELETE` are idempotent by HTTP semantics. `POST` is not, unless the server supports an **idempotency key** header (a client-generated UUID per logical operation, which the server uses to deduplicate). Payments and orders must use one.
- **Likely to succeed**: network errors, timeouts, 408, 429, 502, 503, 504. Never 400, 401 (that is the refresh path), 403, 404 or 422: the same request will fail the same way.
- **Backoff**: exponential delays with **jitter** (random spread) so a fleet of phones does not retry in lockstep after an outage, capped at a maximum, with a small number of attempts (2 or 3).
- **`Retry-After`**: honour it on 429 and 503.
- **Cancellation**: a retry loop must stop when the caller aborts.

### Validating responses

TypeScript types disappear at runtime. If the server sends `price: "12.50"` where your type says `number`, nothing complains until some arithmetic yields `NaN` three screens later. Validate at the boundary with a schema library (zod, valibot) and turn failures into a typed `decoding` error, reported to your crash tool with the endpoint name. Validation costs CPU on the JS thread, so validate the parts the app depends on, not every field of a huge feed, or validate only in development and staging for the heaviest endpoints.

### Code generation from OpenAPI

When the backend publishes an OpenAPI schema, generate the client types instead of writing them by hand:

- **openapi-typescript** generates path and schema types; **openapi-fetch** is a tiny typed `fetch` wrapper that uses them.
- **Orval** and **Hey API** (`@hey-api/openapi-ts`) generate clients, zod schemas, and TanStack Query hooks.
- For GraphQL, GraphQL Code Generator plays the same role (covered in the realtime and GraphQL topic).

Generation turns backend changes into compile errors in the app, which is exactly where you want them. Run it in CI against the deployed schema and fail the build on drift.

## Code examples

### A typed error model and a small API client over `fetch`

```typescript
// api/errors.ts
// A discriminated union: the UI switches on `kind` and TypeScript narrows the fields.
export type ApiError =
  | { kind: 'network'; message: string }                       // no connectivity, DNS, TLS
  | { kind: 'timeout'; afterMs: number }
  | { kind: 'cancelled' }                                       // the caller aborted
  | { kind: 'http'; status: number; code?: string; message?: string; retryAfterMs?: number }
  | { kind: 'decoding'; endpoint: string; issues: string };     // response did not match schema

export class ApiException extends Error {
  constructor(public readonly error: ApiError) {
    super(`ApiError(${error.kind})`);
    this.name = 'ApiException';
  }
}

export const isApiException = (e: unknown): e is ApiException => e instanceof ApiException;
```

```typescript
// api/abort.ts
// Combines an optional caller signal with a timeout and remembers which one fired.
// It also works before React Native 0.87, which added AbortSignal.timeout and AbortSignal.any.
export function withTimeout(timeoutMs: number, outer?: AbortSignal) {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onOuterAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener('abort', onOuterAbort);
  }

  return {
    signal: controller.signal,
    didTimeOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuterAbort);
    },
  };
}
```

```typescript
// api/client.ts
import { z } from 'zod';
import { ApiException } from './errors';
import { withTimeout } from './abort';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestOptions<T> {
  method?: Method;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  schema: z.ZodType<T>;          // every call states what it expects back
  signal?: AbortSignal;
  timeoutMs?: number;
  idempotencyKey?: string;       // required by the server for retryable POSTs
  auth?: boolean;                // default true
}

export interface ClientConfig {
  baseUrl: string;
  getAccessToken: () => Promise<string | null>;
  // Single-flight refresh: gets the token the server rejected, returns the one to retry with.
  onUnauthorized: (rejectedToken: string | null) => Promise<string | null>;
  defaultTimeoutMs?: number;
}

// Seconds or an HTTP date. A missing header must not become 0 (Number(null) is 0).
function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

export function createApiClient(config: ClientConfig) {
  const defaultTimeout = config.defaultTimeoutMs ?? 15_000;

  async function send<T>(path: string, options: RequestOptions<T>, refreshedToken?: string): Promise<T> {
    const url = new URL(path, config.baseUrl);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
    // Never send the token to another host (path could be an absolute URL).
    const useAuth = options.auth !== false && url.origin === new URL(config.baseUrl).origin;
    const token = useAuth ? (refreshedToken ?? (await config.getAccessToken())) : null;
    if (token) headers.Authorization = `Bearer ${token}`;

    const timeoutMs = options.timeoutMs ?? defaultTimeout;
    const timeout = withTimeout(timeoutMs, options.signal);

    let response: Response;
    let text: string;
    try {
      response = await fetch(url.toString(), {
        method: options.method ?? 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: timeout.signal,
      });
      text = await response.text();        // inside the try: the timeout must cover the body too
      if (timeout.signal.aborted) throw new Error('aborted while reading the body');
    } catch (e) {
      // fetch rejects only for transport problems and aborts.
      if (timeout.didTimeOut()) throw new ApiException({ kind: 'timeout', afterMs: timeoutMs });
      if (options.signal?.aborted) throw new ApiException({ kind: 'cancelled' });
      throw new ApiException({ kind: 'network', message: e instanceof Error ? e.message : String(e) });
    } finally {
      timeout.dispose();
    }

    // 401: refresh once, then repeat the request with the new token.
    if (response.status === 401 && useAuth && !refreshedToken) {
      const newToken = await config.onUnauthorized(token);
      if (newToken) return send(path, options, newToken);
    }

    // Error bodies are not guaranteed to be JSON, and 204 No Content has no body at all.
    let json: unknown;
    let isJson = true;
    try {
      json = text === '' ? undefined : JSON.parse(text);
    } catch {
      isJson = false;
    }

    if (!response.ok) {
      const body = (json ?? {}) as { code?: string; message?: string };
      throw new ApiException({
        kind: 'http',
        status: response.status,
        code: body.code,
        message: body.message ?? (text.slice(0, 200) || undefined),
        retryAfterMs: parseRetryAfter(response.headers.get('Retry-After')),
      });
    }
    if (!isJson) throw new ApiException({ kind: 'decoding', endpoint: path, issues: 'The body is not JSON' });

    const result = options.schema.safeParse(json);
    if (!result.success) {
      throw new ApiException({ kind: 'decoding', endpoint: path, issues: result.error.message });
    }
    return result.data;
  }

  return { send };
}
```

### Endpoint modules with schemas

```typescript
// features/rides/ridesApi.ts
import { z } from 'zod';
import type { createApiClient } from '../../api/client';

export const RideSchema = z.object({
  id: z.string(),
  status: z.enum(['requested', 'accepted', 'arriving', 'in_progress', 'completed', 'cancelled']),
  fare: z.object({ amountMinor: z.number().int(), currency: z.string().length(3) }),
  driver: z.object({ name: z.string(), plate: z.string() }).nullable(),
});
export type Ride = z.infer<typeof RideSchema>;   // the type comes from the schema: one source of truth

export function createRidesApi(client: ReturnType<typeof createApiClient>) {
  return {
    getRide: (id: string, signal?: AbortSignal) =>
      client.send(`/v1/rides/${encodeURIComponent(id)}`, { schema: RideSchema, signal }),

    requestRide: (input: { pickup: string; dropoff: string }, idempotencyKey: string) =>
      client.send('/v1/rides', {
        method: 'POST',
        body: input,
        schema: RideSchema,
        idempotencyKey,          // generated once per user action, reused on retry
      }),
  };
}
```

### Single-flight token refresh

```typescript
// auth/refreshManager.ts
import * as SecureStore from 'expo-secure-store';
import { withTimeout } from '../api/abort';

type Tokens = { accessToken: string; refreshToken: string };

let accessTokenInMemory: string | null = null;     // hot path: never read secure storage per request
let refreshInFlight: Promise<string | null> | null = null;
let session = 0;                                   // grows on sign-in and sign-out, so late results are dropped

export async function getAccessToken(): Promise<string | null> {
  if (accessTokenInMemory) return accessTokenInMemory;
  const startedIn = session;
  const stored = await SecureStore.getItemAsync('accessToken');
  // A refresh, a sign-in or a sign-out may have finished during the read: its value wins.
  if (session === startedIn) accessTokenInMemory ??= stored;
  return accessTokenInMemory;
}

/** Sign-in passes the new tokens, sign-out passes null. */
export async function setSession(tokens: Tokens | null): Promise<void> {
  session += 1;
  accessTokenInMemory = tokens?.accessToken ?? null;
  refreshInFlight = null;
  if (tokens) await saveTokens(tokens);
  else await Promise.all([SecureStore.deleteItemAsync('refreshToken'), SecureStore.deleteItemAsync('accessToken')]);
}

const saveTokens = (tokens: Tokens) =>
  Promise.all([
    SecureStore.setItemAsync('refreshToken', tokens.refreshToken),
    SecureStore.setItemAsync('accessToken', tokens.accessToken),
  ]);

export function refreshAccessToken(signOut: () => void, rejectedToken: string | null): Promise<string | null> {
  // Another request refreshed while this one was on its way: just use the newer token.
  if (rejectedToken && accessTokenInMemory && accessTokenInMemory !== rejectedToken) {
    return Promise.resolve(accessTokenInMemory);
  }
  // Every caller that hits a 401 while a refresh runs shares this one promise.
  if (refreshInFlight) return refreshInFlight;
  const run = doRefresh(signOut).finally(() => {
    if (refreshInFlight === run) refreshInFlight = null;   // the next expiry starts a fresh refresh
  });
  refreshInFlight = run;
  return run;
}

async function doRefresh(signOut: () => void): Promise<string | null> {
  const startedIn = session;
  const timeout = withTimeout(15_000);               // a hanging refresh would block every request
  try {
    const refreshToken = await SecureStore.getItemAsync('refreshToken');
    if (session !== startedIn) return null;
    if (!refreshToken) {
      signOut();
      return null;
    }
    const response = await fetch('https://api.example.com/v1/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      signal: timeout.signal,
    });
    const tokens = response.ok ? ((await response.json()) as Tokens) : null;
    if (session !== startedIn) return null;          // the user signed out meanwhile: drop the result
    if (response.status === 400 || response.status === 401) {
      await setSession(null);                        // refresh token revoked or expired: session is over
      signOut();
      return null;
    }
    if (!tokens) return null;                        // server trouble: let the original call fail, keep the session
    // Persist the rotated refresh token before the new access token is used: the old one is dead.
    await saveTokens(tokens);
    if (session !== startedIn) return null;
    accessTokenInMemory = tokens.accessToken;
    return tokens.accessToken;
  } catch {
    return null;                                     // offline or timed out: do not sign out
  } finally {
    timeout.dispose();
  }
}
```

Wiring it together:

```typescript
// api/index.ts
import { createApiClient } from './client';
import { getAccessToken, refreshAccessToken } from '../auth/refreshManager';
import { authStore } from '../auth/authStore';
import { createRidesApi } from '../features/rides/ridesApi';

export const apiClient = createApiClient({
  baseUrl: process.env.EXPO_PUBLIC_API_URL ?? 'https://api.example.com',
  getAccessToken,
  onUnauthorized: (rejected) => refreshAccessToken(() => authStore.getState().signOut(), rejected),
});

export const ridesApi = createRidesApi(apiClient);
```

### Retry with exponential backoff, jitter and `Retry-After`

```typescript
// api/retry.ts
import { ApiException } from './errors';

const RETRYABLE_STATUS = new Set([408, 429, 502, 503, 504]);

function isRetryable(e: unknown): boolean {
  if (!(e instanceof ApiException)) return false;
  const err = e.error;
  if (err.kind === 'network' || err.kind === 'timeout') return true;
  return err.kind === 'http' && RETRYABLE_STATUS.has(err.status);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ApiException({ kind: 'cancelled' }));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ApiException({ kind: 'cancelled' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  { attempts = 3, baseMs = 300, maxMs = 5_000, signal }: { attempts?: number; baseMs?: number; maxMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (e) {
      if (attempt >= attempts || !isRetryable(e)) throw e;
      const serverHint = e instanceof ApiException && e.error.kind === 'http' ? e.error.retryAfterMs : undefined;
      if (serverHint !== undefined && serverHint > maxMs) throw e;   // too long to wait here: let the caller decide
      // "Full jitter": a random delay between 0 and the exponential cap.
      const exponential = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
      const delay = serverHint ?? Math.random() * exponential;
      await sleep(delay, signal);
    }
  }
}

// Usage: a GET is safe to retry; a POST only with an idempotency key.
// const ride = await withRetry(() => ridesApi.getRide(id, signal), { signal });
```

### The same concerns with axios interceptors

```typescript
// api/axiosClient.ts
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { getAccessToken, refreshAccessToken } from '../auth/refreshManager';
import { authStore } from '../auth/authStore';

type RetriableConfig = InternalAxiosRequestConfig & { _retriedAfterRefresh?: boolean };

export const http = axios.create({
  baseURL: 'https://api.example.com',
  allowAbsoluteUrls: false,             // an absolute URL must not carry our token to another host
  timeout: 15_000,                      // axios has a real timeout option
  headers: { Accept: 'application/json' },
});

http.interceptors.request.use(async (config) => {
  const token = await getAccessToken();
  if (token) config.headers.set('Authorization', `Bearer ${token}`);
  return config;
});

http.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as RetriableConfig | undefined;
    if (error.response?.status === 401 && original && !original._retriedAfterRefresh) {
      original._retriedAfterRefresh = true;    // guard against an infinite 401 loop
      const rejected = String(original.headers.get('Authorization') ?? '').replace('Bearer ', '');
      const token = await refreshAccessToken(() => authStore.getState().signOut(), rejected || null);
      if (token) return http(original);        // the request interceptor adds the new token
    }
    return Promise.reject(error);
  },
);
```

### Upload with progress through `XMLHttpRequest`

```typescript
// api/upload.ts
export function uploadFile(
  url: string,
  file: { uri: string; name: string; type: string },
  token: string,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ id: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Upload cancelled'));
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const form = new FormData();
    // React Native streams the file from disk natively; it never enters JS memory.
    form.append('file', file as unknown as Blob);

    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.timeout = 120_000;

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(`Upload failed with ${xhr.status}`));
      try {
        resolve(JSON.parse(xhr.responseText) as { id: string });
      } catch (e) {
        reject(e);                              // thrown inside an event handler it would never settle the promise
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.ontimeout = () => reject(new Error('Upload timed out'));
    xhr.onabort = () => reject(new Error('Upload cancelled'));

    xhr.onloadend = () => signal?.removeEventListener('abort', onAbort);
    signal?.addEventListener('abort', onAbort);
    xhr.send(form);
  });
}
```

For uploads that must finish while the app is in the background (videos, large photo batches), a JavaScript upload is the wrong tool: the OS suspends the JS runtime. Use a native background upload: a library on top of `NSURLSession` background sessions and Android WorkManager. `expo-file-system`'s upload task uses a background session on iOS by default, but its JavaScript promise is lost if the app is terminated, and it gives no such guarantee on Android.

### Reading a streamed response with `expo/fetch`

```typescript
// ai/streamCompletion.ts
import { fetch } from 'expo/fetch';   // WinterCG fetch with a real ReadableStream body

export async function streamText(url: string, prompt: string, onChunk: (text: string) => void, signal?: AbortSignal) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ prompt }),
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`Stream failed: ${response.status}`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    // Raw text: one chunk can hold several SSE events or half of one, so the caller buffers and parses.
    onChunk(decoder.decode(value, { stream: true }));  // a chunk may split a multi-byte char: stream: true handles it
  }
}
```

### A generated, typed client with openapi-fetch

```typescript
// api/generated.ts is produced by: npx openapi-typescript https://api.example.com/openapi.json -o api/schema.d.ts
import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from './schema';
import { getAccessToken } from '../auth/refreshManager';

const authMiddleware: Middleware = {
  async onRequest({ request }) {
    const token = await getAccessToken();
    if (token) request.headers.set('Authorization', `Bearer ${token}`);
    return request;
  },
};

export const api = createClient<paths>({ baseUrl: 'https://api.example.com' });
api.use(authMiddleware);

// Path, params and response are all checked against the schema at compile time.
export async function loadRide(id: string) {
  const { data, error, response } = await api.GET('/v1/rides/{rideId}', { params: { path: { rideId: id } } });
  // `error` is undefined when a failed response has an empty body, so check the status.
  if (!response.ok) throw error ?? new Error(`HTTP ${response.status}`);
  return data;   // typed from the OpenAPI response schema
}
```

### Using the client from a screen

```tsx
// features/rides/RideScreen.tsx
import { useQuery } from '@tanstack/react-query';
import { Text, View, ActivityIndicator, Pressable } from 'react-native';
import { ridesApi } from '../../api';
import { isApiException, type ApiError } from '../../api/errors';

function messageFor(error: ApiError): string {
  switch (error.kind) {
    case 'network': return 'You appear to be offline.';
    case 'timeout': return 'The server is taking too long. Try again.';
    case 'http': return error.status === 404 ? 'This ride no longer exists.' : 'Something went wrong on our side.';
    case 'decoding': return 'Please update the app to see this ride.';
    case 'cancelled': return '';
  }
}

export function RideScreen({ rideId }: { rideId: string }) {
  // TanStack Query passes an AbortSignal and aborts it when the query is no longer needed.
  const query = useQuery({
    queryKey: ['ride', rideId],
    queryFn: ({ signal }) => ridesApi.getRide(rideId, signal),
  });

  if (query.isPending) return <ActivityIndicator />;
  if (query.isError && query.data === undefined) {   // a failed background refetch keeps showing the old data
    const text = isApiException(query.error) ? messageFor(query.error.error) : 'Unexpected error.';
    return (
      <View>
        <Text>{text}</Text>
        <Pressable onPress={() => query.refetch()}><Text>Retry</Text></Pressable>
      </View>
    );
  }
  return <Text>{query.data.status}</Text>;
}
```

## Pitfalls and interview traps

> [!TRAP]
> "`fetch` throws on a 500." It does not. `fetch` resolves for every HTTP response, including 404 and 500, and rejects only for transport failures and aborts. Always check `response.ok` (or use a client that rejects on non-2xx, like axios or ky).

> [!TRAP]
> "`fetch` in React Native is the native browser implementation." In core it is a JavaScript polyfill over React Native's `XMLHttpRequest`, which calls the native `Networking` module (`NSURLSession` on iOS, OkHttp on Android). That is why there is no streaming `response.body` in core, no timeout option, and why cookies come from the native cookie store. Expo apps get Expo's own native `fetch` as the global since SDK 56, which does stream.

> [!WARNING]
> No timeout means a request can hang. React Native sets the native timeouts to 0 on iOS and Android, which means none, so a server that accepts the connection and never answers leaves a spinner forever. Every request goes through a client with a timeout.

> [!TRAP]
> Refreshing the token separately for every 401. With refresh token rotation, parallel refreshes invalidate each other and log the user out at random. Use a single in-flight refresh promise that every 401 awaits.

> [!TRAP]
> Retrying a `POST` because "it timed out". A timeout means you do not know whether the server processed it. Retrying a payment or an order without an idempotency key can charge twice. Retry non-idempotent calls only with a server-supported idempotency key generated once per user action.

> [!WARNING]
> Logging the user out on any refresh failure. If the refresh call fails because the device is offline or the server returns 503, the session is still valid. Sign out only when the refresh endpoint explicitly rejects the refresh token (400 or 401).

> [!TRAP]
> Trusting TypeScript types for server data. `as Ride` is a promise to the compiler, not a check. Validate at the boundary or accept that a backend change will surface as a crash far from its cause.

> [!WARNING]
> Huge JSON responses parse on the JS thread. A 5 MB feed response blocks gestures and animations driven from JavaScript while `JSON.parse` runs. Paginate, ask the backend for smaller shapes, or move the heavy part to a native module. This is also why "it is fast on my iPhone" means nothing for a low-end Android device.

> [!TRAP]
> Putting API keys or secrets in `EXPO_PUBLIC_` variables or in code "because it is compiled". The JS bundle (even as Hermes bytecode) is trivially extracted from the app. Anything in the bundle is public. Secrets stay on your server; the app gets short-lived, user-scoped tokens.

## Interview questions

### Q1. How does `fetch` work in React Native, from your call down to the network?

In core React Native the global `fetch` is a JavaScript polyfill, derived from the `whatwg-fetch` package, implemented on top of React Native's own `XMLHttpRequest`. When I call `fetch`, it creates an XHR, sets the method, headers and body, and sends it. React Native's XHR implementation calls a native module called `Networking` with a request ID. On iOS that module runs the request with `NSURLSession`; on Android with OkHttp. The actual I/O happens on native background threads.

As the response comes in, the native side emits events (response received, data, completion, error) back to the JavaScript thread. The XHR collects the body and fires `onload`, the polyfill resolves the `Response`, and `response.json()` parses the string with `JSON.parse` on the JS thread.

Three practical consequences follow: waiting on the network is free for the UI, but parsing a large body is not; `response.body` is not a readable stream in core React Native; and timeouts, cookies, TLS and HTTP/2 are whatever the native stack does, so they can differ between platforms. In an Expo app I would add that since SDK 56 the global `fetch` is Expo's own native implementation, which skips `XMLHttpRequest` and does have a streaming body.

### Q2. What does this code print if the server returns a 500 with a JSON body?

```typescript
async function load() {
  try {
    const res = await fetch('https://api.example.com/items');
    const data = await res.json();
    console.log('success', data.length);
  } catch (e) {
    console.log('failed');
  }
}
```

It does not print "failed". `fetch` resolves for any HTTP status, so `res` is a response with `status` 500 and `ok` false. `res.json()` parses the error body, say `{ "message": "Internal error" }`, and `data.length` is `undefined`, so it prints `success undefined`. If the 500 body is an HTML error page, `res.json()` rejects with a `SyntaxError` and it prints "failed", but for the wrong reason.

The fix is to check `res.ok` first and turn non-2xx responses into a typed error, ideally inside one API client so no call site can forget.

### Q3. How do you implement timeouts and cancellation with `fetch`?

`fetch` accepts an `AbortSignal`. I create an `AbortController`, pass `controller.signal` to `fetch`, and call `controller.abort()` to cancel; the promise rejects (with an `AbortError` in core, a `FetchError` with Expo's `fetch`) and the native request is cancelled too, so no more bandwidth is wasted. In the `catch` I check `signal.aborted` rather than the error's name.

A timeout is the same mechanism driven by a timer: start a `setTimeout` that aborts, and clear it when the body has been read, not already when the headers arrive. If the caller also passes its own signal (for example TanStack Query's signal when the component unmounts), I combine them: abort the inner controller when either fires, and remember which one fired so I can report `timeout` versus `cancelled` correctly. `AbortSignal.timeout()` and `AbortSignal.any()` do the same and are in React Native core since 0.87; on older versions I write the helper by hand.

Cancellation is not only for performance. Without it, a slow response for an old search query can arrive after the newer one and overwrite the screen. That race is covered in the async patterns topic.

### Q4. Your app sometimes shows an infinite spinner on Android but never on iOS. What do you suspect?

First a request with no timeout: if the server or a middlebox accepts the connection and never sends a response, the request waits forever and the promise never settles. That alone does not explain the difference, though. Many people say that iOS gives up after 60 seconds, but that is only `NSURLSession`'s default: React Native sets the timeout to 0, which means none, on iOS as well as in Android's OkHttp client. So the same request can hang on iOS too, and I look for what differs on Android: the network those phones are on, or a native module whose Android code never settles its promise.

I confirm it in the Network panel of React Native DevTools or with a proxy such as Charles or Proxyman: the request stays pending. The fix is structural: every request goes through the API client, which applies a default timeout with `AbortController` and maps it to a `timeout` error the UI can render with a retry button. For uploads I set a longer timeout per call rather than none.

### Q5. Why is `JSON.parse` a performance concern in React Native but rarely in a native app?

Because of where it runs. In a native iOS app I would decode JSON with `Codable` on a background task, and the main thread never sees it. In React Native the body arrives on the JavaScript thread, and `response.json()` runs `JSON.parse` there. That thread also runs React rendering, effects, and any animation or gesture logic that is not on the UI thread.

Parsing a few kilobytes is nothing. Parsing several megabytes, then mapping it into view models, can take tens or hundreds of milliseconds on a low-end Android device, during which taps and JS-driven animations stall. Hermes is fast at `JSON.parse`, but it is still single-threaded work.

The fixes, in order: paginate and request only the fields the screen needs (a backend-for-frontend or GraphQL helps), avoid deep transformations on every response, defer non-urgent processing, and for truly heavy data move parsing and storage into native code or a JSI-based database so JavaScript only receives what is displayed.

### Q6. `fetch` versus axios in React Native: what would you choose and why?

In core React Native both end up on the same native networking module, so neither is faster at the network level (in Expo apps the global `fetch` has its own native module, while axios still uses XHR by default). The difference is ergonomics and size.

`fetch` is built in, standard, and works with modern libraries like openapi-fetch and TanStack Query without adapters. Its gaps are that it resolves on HTTP errors, has no timeout option, no interceptors and no upload progress; I fill those with a thin client wrapper.

axios rejects on non-2xx with a rich `AxiosError`, has a `timeout` option, request and response interceptors, and `onUploadProgress`. It costs over 20 KB gzipped, and its interceptor model makes some flows (such as single-flight refresh) slightly awkward because the retried request goes back through the request interceptors.

My default is a small wrapper over `fetch`, or ky if the team wants retries and hooks out of the box, plus generated types. I pick axios when the team already has a mature axios layer or needs upload progress without XHR code. The decision that actually matters is that all calls go through one client.

### Q7. How do you handle access token refresh when many requests fail with 401 at the same time?

With a single-flight refresh. The first request that receives a 401 starts the refresh call and stores the promise in a module-level variable. Every other request that receives a 401 while that promise is pending awaits the same promise instead of starting its own refresh. When it resolves with a new access token, each waiting request retries once with the new token. When it settles, the stored promise is cleared so a future expiry triggers a new refresh.

Details that make it production-ready:

- Mark retried requests so a second 401 does not loop.
- A 401 for an old token that arrives after the refresh has finished retries with the new token instead of refreshing again.
- Persist the rotated refresh token before using the new access token, because with rotation the old refresh token is now invalid.
- Sign out only when the refresh endpoint itself rejects the refresh token (400 or 401). A network error, a timeout or a 503 during refresh is not a reason to destroy the session.
- Optionally refresh proactively a minute before the access token's `exp`, but keep the 401 path because device clocks are often wrong.
- Keep the access token in memory for the hot path; reading the Keychain on every request is slow and can fail when the device is locked.

> [!SENIOR]
> I also make sure only one place in the app can refresh. In a codebase with axios for REST, Apollo for GraphQL and a WebSocket client, each one tends to grow its own refresh logic, and they race each other. One `AuthSession` module owns tokens and the refresh promise; every transport asks it for a token and reports 401s to it.

### Q8. Which requests are safe to retry automatically, and how do you retry them?

Two conditions: the request is idempotent and the failure is transient.

Idempotent means repeating it has the same effect as doing it once: `GET`, `HEAD`, `PUT`, `DELETE` by HTTP semantics. A `POST` that creates an order or a payment is not, unless the server supports an idempotency key: the client generates a UUID once per user action, sends it in a header, and reuses it on every retry; the server stores the result per key and returns the same result instead of creating a duplicate.

Transient failures are network errors, timeouts, 408, 429, 502, 503 and 504. I do not retry 4xx validation errors, 403 or 404, and 401 goes through the refresh path instead.

For the delay I use exponential backoff with full jitter (a random delay between zero and an exponentially growing cap), two or three attempts, a maximum delay, and I honour `Retry-After` when the server sends it. The jitter matters at scale: after a backend outage, a million phones retrying at exactly 1, 2 and 4 seconds produce synchronised spikes that knock the backend over again. The retry loop must also stop immediately when the caller aborts.

### Q9. How do you design the error model for an API layer?

I model errors as a discriminated union with a `kind` field: `network`, `timeout`, `cancelled`, `http` (with status, a machine-readable error code from the body, and a server message), and `decoding` (the response did not match the schema). The client is the only place that creates these, mapping from `fetch` rejections, response statuses and schema validation.

The benefits: the UI can switch on `kind` and TypeScript narrows the fields, so "offline", "try again" and "update the app" become distinct, tested states; analytics and crash reporting get structured data (endpoint, status, code) instead of "Network request failed"; and `cancelled` can be filtered out so aborted requests never show an error toast.

I keep a business-level error code from the backend (`RIDE_ALREADY_CANCELLED`) separate from the HTTP status, because the UI needs the former, and I agree that list with the backend team as part of the API contract.

### Q10. What is wrong with this code?

```tsx
function Profile({ userId }: { userId: string }) {
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => {
    fetch(`https://api.example.com/users/${userId}`)
      .then((r) => r.json())
      .then(setUser);
  }, [userId]);
  return <Text>{user?.name}</Text>;
}
```

Several things. There is no error handling: a 500 resolves and sets `user` to an error body, and a network failure is an unhandled rejection. There is no loading or error state. There is no cancellation: if `userId` changes quickly, the response for the old ID can arrive last and show the wrong person. There is no timeout. The response is not validated, so `User` is a hope. And the component talks to the network directly, so auth headers, base URL and retries are duplicated everywhere.

A minimal fix inside the effect uses an `AbortController` and aborts in the cleanup. The real fix is to call a typed repository function through TanStack Query (`useQuery` with `queryKey: ['user', userId]`), which handles loading, errors, cancellation, caching and deduplication, with the API client providing timeouts, auth and error mapping.

### Q11. Why validate API responses at runtime if you already use TypeScript?

Because TypeScript types are erased at compile time and the server is outside the compiler's control. A type annotation on a response is an assumption. When the backend renames a field, sends `null` for something you typed as required, or a proxy returns HTML, the app receives it silently, and the failure appears later as `undefined is not a function` in an unrelated component, which is hard to diagnose.

With a schema (zod, valibot) at the client boundary, the mismatch is caught where it happens, reported with the endpoint and the failing path, and turned into a `decoding` error the UI can handle ("please update the app"). The schema can also be the source of the TypeScript type via `z.infer`, so there is one definition.

The trade-off is CPU on the JS thread and bundle size. For big list endpoints I validate the item shape strictly in development and staging, and more loosely in production, or validate only the fields the screen depends on.

### Q12. How do you keep the mobile client in sync with a backend API that changes often?

Generate the client from the contract. If the backend publishes OpenAPI, I use openapi-typescript with openapi-fetch, or Orval or Hey API if we also want zod schemas and TanStack Query hooks generated. For GraphQL, GraphQL Code Generator. A CI job regenerates from the deployed schema; if the diff breaks compilation, the pull request fails before a user sees it.

Generation solves the "compile time" half. The other half is that mobile apps live for months on old versions, so I also push for **backward-compatible API evolution**: additive changes only, no renamed or removed fields while old app versions are still in use, new required fields only behind a new endpoint version, and a minimum supported version with a forced-update screen as the last resort. I track usage by app version so the backend knows when an old field can finally go.

> [!SENIOR]
> In a large organisation I add contract tests (the mobile repo publishes the operations it uses, and the backend CI checks they still validate) because generation alone only protects the newest app build, not the ones already in users' pockets.

### Q13. How do you upload a large file and show progress?

I do not read the file into JavaScript. With `XMLHttpRequest`, React Native's `FormData` accepts `{ uri, name, type }` for a file part, and the native networking module streams it from disk (Expo's `fetch` rejects such a part and wants an `expo-file-system` `File`). For progress, `fetch` has no upload progress event, so I use `XMLHttpRequest` directly and listen to `xhr.upload.onprogress`, or axios with `onUploadProgress`, which uses XHR underneath. I set a long, explicit timeout and wire an `AbortSignal` to `xhr.abort()` for a cancel button.

If the upload is large or must survive the user leaving the app, a JavaScript-driven upload is the wrong tool, because iOS suspends the app and the JS runtime shortly after it goes to the background. Then I use a native background transfer: `NSURLSession` background sessions on iOS and WorkManager on Android, usually through a dedicated library (`expo-file-system`'s upload task covers the iOS session, not WorkManager), and I make the server side resumable (chunked or tus-style uploads) so a lost connection restarts from the last chunk, not from zero.

### Q14. How would you implement streaming, for example a chat answer that arrives token by token?

First I check the transport: server-sent events over HTTP, a WebSocket, or chunked HTTP. In core React Native the built-in `fetch` does not give me a readable `response.body`, so the usual web code with `getReader()` does not work; in an Expo app on SDK 56 or later the global `fetch` does.

Options: `expo/fetch`, which is a natively implemented, WinterCG-compliant `fetch` whose body is a real `ReadableStream`; `XMLHttpRequest` with `onprogress`, reading the growing `responseText` with a cursor and splitting on SSE event boundaries; or an SSE library such as `react-native-sse`. If the conversation is bidirectional and long-lived, a WebSocket is better.

On the UI side I batch updates: appending to React state for every token can mean hundreds of re-renders per second. I accumulate chunks in a ref and flush to state on a timer or once per frame, and render the growing text in a component that is cheap to update.

### Q15. Where do cookies live in a React Native app, and what problems can they cause?

In the native cookie store: `NSHTTPCookieStorage` on iOS and a cookie jar on Android that React Native bridges to the system's WebView cookie manager. The native stack stores `Set-Cookie` responses and attaches cookies to later requests automatically, and they persist across app launches.

Problems: logging out does not clear them unless you do it explicitly (`Networking.clearCookies` from `react-native`, or a maintained cookie library; `@react-native-cookies/cookies` is deprecated and no longer builds on Android with Gradle 9), so a "logged out" user can still be authenticated by a session cookie; cookies set by a WebView and by `fetch` may or may not be shared depending on the platform and WebView configuration, which breaks hybrid login flows; and cookie-based CSRF protections designed for browsers do not map cleanly to an app. For mobile APIs I prefer bearer tokens in the `Authorization` header, which the client controls completely, and I use cookies only when an embedded web flow requires them.

### Q16. How do you detect offline and react to connectivity changes?

`@react-native-community/netinfo` (or `expo-network`) reports connection type and `isInternetReachable`, which comes from the operating system's own check or from probing a URL. I treat it as a hint, not truth: a device can be "connected" to a captive portal Wi-Fi with no internet, and reachability can change between the check and the request. So the real signal is the request result: a `network` or `timeout` error.

Integration: TanStack Query's `onlineManager` can be wired to NetInfo so queries pause while offline and refetch when the connection returns, and `focusManager` to `AppState` so data refreshes when the app returns to the foreground (both covered in the TanStack Query topic). Writes made while offline go into an outbox and are sent when connectivity returns, which is covered in the databases and offline-first sync topic. In the UI, an offline banner driven by NetInfo is fine, but disabling every button because NetInfo said "offline" is not, because it is often wrong.

### Q17. How do you test the API layer?

At three levels. Unit tests for the client logic (error mapping, the refresh single flight, retry decisions, timeout versus cancel) with `fetch` mocked or with fake timers for the backoff; these are pure TypeScript and fast. Integration tests for screens with Mock Service Worker (MSW), which intercepts requests at the network level so components use the real client and the real TanStack Query setup against scripted responses, including 401 then success, slow responses and malformed bodies. Contract checks in CI: regenerate types from the backend schema and fail on drift.

The single-flight refresh deserves a dedicated test: fire five requests that all get 401, assert exactly one refresh call, and assert all five retried with the new token. That bug is common, intermittent in production, and trivial to catch in a test.

### Q18. You lead a team whose app makes 60 requests on startup and is slow on 3G. How do you approach it?

I measure first: the Network panel in React Native DevTools and a proxy show the waterfall; a trace from app start to first meaningful screen shows which requests are on the critical path. Usually I find three problems: requests that wait for each other although they are independent (a waterfall of awaits), duplicate requests from several components asking for the same resource, and requests for data the first screen does not show.

The fixes, by impact: make independent requests concurrent with `Promise.all` or parallel queries; deduplicate through a shared server cache (TanStack Query or RTK Query) so a key is fetched once; defer everything not needed for the first screen until after it renders; serve the first screen from persisted cache (stale-while-revalidate) so the user sees content instantly; and work with the backend on an aggregate endpoint or GraphQL query for the start screen. HTTP/2 already multiplexes connections in the native stack, so the issue is rarely connection count; it is latency multiplied by sequential round trips.

> [!SENIOR]
> I would add a startup request budget to CI: a test that boots the app with MSW and fails if the number of requests before the first screen grows. Performance regressions in networking are almost always someone adding "one small call" to a startup path, and a budget makes that a conversation instead of a surprise.

## Problem solving

### Problem 1: Deduplicate concurrent identical GET requests

Several components request `/v1/config` at the same moment during startup. Write a wrapper `dedupe(key, fn)` so that concurrent calls with the same key share one in-flight promise, while later calls (after it settles) trigger a new request.

#### Solution

```typescript
const inFlight = new Map<string, Promise<unknown>>();

export function dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;

  const promise = fn().finally(() => {
    // Remove only if it is still our promise (defensive against manual resets).
    if (inFlight.get(key) === promise) inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

// Usage:
// const config = await dedupe('GET /v1/config', () => apiClient.send('/v1/config', { schema: ConfigSchema }));
```

Removing the entry in `finally` means failures are not cached, so the next call retries. One caveat a senior answer mentions: sharing a promise means sharing cancellation. If one caller aborts, the others must not be affected, so the shared request should not use any single caller's signal; cancel it only when every caller has gone. This is exactly what TanStack Query's query deduplication does for you, which is a good reason to use it instead of hand-rolling this in app code.

### Problem 2: A request queue with a concurrency limit

An app syncs 300 photos' metadata on login. Sending 300 requests at once saturates the connection and the server rate-limits. Write `mapWithConcurrency(items, limit, worker)` that runs at most `limit` workers at a time, preserves result order, and stops scheduling new work if a signal aborts.

#### Solution

```typescript
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;                      // one failure stops the other lanes too

  async function runLane(): Promise<void> {
    while (next < items.length && !failed) {
      if (signal?.aborted) throw new Error('Aborted');
      const index = next++;                // safe: JavaScript is single-threaded between awaits
      try {
        results[index] = await worker(items[index], index);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  }

  const lanes = Array.from({ length: Math.min(limit, items.length) }, () => runLane());
  await Promise.all(lanes);                // first rejection rejects the whole map
  return results;
}

// await mapWithConcurrency(photos, 4, (p) => withRetry(() => api.uploadMeta(p)), signal);
```

`next++` is safe without a lock because JavaScript runs one piece of code at a time on the JS thread; two lanes can never read `next` between each other's read and increment. If you want "all settled" semantics (keep going when one fails), catch inside the worker and store a result object instead of throwing.

### Problem 3: Fix the refresh interceptor

```typescript
http.interceptors.response.use(undefined, async (error) => {
  if (error.response?.status === 401) {
    const { data } = await http.post('/auth/refresh', { token: await getRefreshToken() });
    await saveTokens(data);
    error.config.headers.Authorization = `Bearer ${data.accessToken}`;
    return http(error.config);
  }
  throw error;
});
```

List the bugs and fix them.

#### Solution

Bugs: (1) every concurrent 401 starts its own refresh, and with rotation they invalidate each other; (2) the refresh call itself goes through `http`, so if refresh returns 401 the interceptor calls refresh again, recursively; (3) a retried request that still gets 401 loops forever, because nothing marks it as retried; (4) a failed refresh rejects with the refresh call's own error, so the caller never sees the original 401, and nothing tells a rejected session (sign out) from a network failure (keep it).

```typescript
import axios from 'axios';

const authHttp = axios.create({ baseURL: 'https://api.example.com', timeout: 10_000 });  // no interceptors
let refreshing: Promise<string | null> | null = null;
let latest: string | null = null;     // set to null again on sign-out

function refreshOnce(sentHeader: unknown): Promise<string | null> {
  // Refreshed while this request was on its way: retry with the newer token.
  if (latest && sentHeader !== `Bearer ${latest}`) return Promise.resolve(latest);
  refreshing ??= (async () => {
    try {
      const { data } = await authHttp.post<{ accessToken: string; refreshToken: string }>('/auth/refresh', {
        token: await getRefreshToken(),
      });
      await saveTokens(data);
      return (latest = data.accessToken);
    } catch (e) {
      // 400 or 401: the refresh token is rejected. Offline, a timeout or a 5xx keeps the session.
      if (axios.isAxiosError(e) && (e.response?.status === 400 || e.response?.status === 401)) signOut();
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

http.interceptors.response.use(undefined, async (error) => {
  const config = error.config;
  if (error.response?.status === 401 && config && !config._retried) {
    config._retried = true;
    const token = await refreshOnce(config.headers.Authorization);
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
      return http(config);
    }
  }
  throw error;
});
```

## Recap

- React Native's own `fetch` is a polyfill over `XMLHttpRequest` (Expo replaces it with a native one since SDK 56), which calls the native `Networking` module (`NSURLSession` on iOS, OkHttp on Android). I/O is native and off the JS thread; parsing is not.
- `fetch` resolves on HTTP errors and rejects only on transport failures and aborts. Always check `ok`, ideally once, in a client.
- No timeout by default, and none at the native level on iOS or Android: apply timeouts with `AbortController`; `AbortSignal.timeout` and `AbortSignal.any` exist in core since 0.87.
- No streaming `response.body` in core's `fetch`: use `expo/fetch`, XHR `onprogress`, an SSE library or a WebSocket.
- One API client owns base URL, auth, timeouts, retries, validation and error mapping. Model errors as a discriminated union (`network`, `timeout`, `cancelled`, `http`, `decoding`).
- Token refresh is single-flight; sign out only when the refresh endpoint says the session is invalid.
- Retry only idempotent requests (or POSTs with an idempotency key) on transient failures, with exponential backoff, jitter and `Retry-After`.
- Validate responses at the boundary (zod) and generate types from OpenAPI or GraphQL schemas; evolve the API backward-compatibly because old app versions live for months.
- Large JSON costs frames; uploads stream from disk with `FormData` `{ uri, name, type }` over XHR, and background transfers belong to native code.
