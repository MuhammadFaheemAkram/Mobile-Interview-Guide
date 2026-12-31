---
title: Realtime, WebSockets & GraphQL
summary: Building realtime features that survive mobile life (backgrounding, network switches, reconnection, missed messages) with WebSockets and server-sent events, and using GraphQL clients such as Apollo and urql with a normalised cache and subscriptions.
level: advanced
tags: [react-native, websocket, sse, realtime, graphql, apollo, urql, subscriptions, caching]
checked: 2026-12-23
---

## Overview

Chat, live ride tracking, order status, collaborative editing and live scores all need data that arrives without the user pulling to refresh. In interviews this becomes two kinds of question.

The first is **realtime transport on mobile**: when to use a WebSocket, server-sent events, polling or push notifications; what happens to a socket when the app goes to the background or the phone switches from Wi-Fi to 4G; how to reconnect without hammering the server; how to avoid losing or duplicating messages; and how to feed a stream of updates into React without re-rendering the screen two hundred times a second.

The second is **GraphQL**: many React Native teams use it because a mobile screen can ask for exactly the data it needs in one round trip. Interviewers ask how a normalised cache works, why a mutation did not update the list, how pagination merges pages, and how subscriptions are transported.

The plain HTTP client, timeouts and token refresh are covered in the networking and API layer topic. Server-state caching for REST (TanStack Query) is covered in the TanStack Query and server state topic. Push notifications and background execution are covered in the brownfield integration and app lifecycle topic.

> [!NOTE]
> **Coming from Flutter or iOS:** React Native's `WebSocket` is the browser API, implemented natively, much like `URLSessionWebSocketTask` or Dart's `WebSocketChannel`, and the lifecycle problems are identical to native: iOS suspends you in the background and the socket dies. Apollo's normalised cache is closest to what you get from a Core Data or Isar store that several screens observe: update one record and every screen that displays it updates.

## How it works under the hood

### Choosing a realtime transport

| Transport | Direction | Works in background | Strengths | Costs |
| --- | --- | --- | --- | --- |
| Short polling | Client pulls | No | Trivial, cache friendly, works through every proxy | Latency equals the interval; wasted requests and battery |
| Long polling | Client pulls, server holds | No | Works where sockets are blocked | One open request per client; awkward to scale |
| Server-sent events (SSE) | Server to client | No | Plain HTTP, automatic event IDs for resume, simple to proxy | One-way; no built-in `EventSource` in React Native |
| WebSocket | Both ways | No | Low latency, low overhead per message, bidirectional | Stateful servers, custom reconnection, sticky load balancing |
| Push notifications (APNs, FCM) | Server to device | Yes | Reach a suspended or killed app | Not guaranteed, rate-limited, payload size limits, not for streaming |

The senior framing: no single transport covers mobile. A ride-hailing app typically uses a WebSocket (or SSE) for driver location **while the screen is open**, push notifications for "your driver has arrived" **when it is not**, and a REST call on foreground to fetch authoritative state because anything could have been missed in between.

### How React Native implements `WebSocket`

`WebSocket` is a global in React Native, implemented by a native module: SocketRocket-based code on iOS and OkHttp's WebSocket on Android. The handshake, TLS, framing and control frames (ping and pong) are native; each received message is delivered to the JavaScript thread as an event and your `onmessage` runs there.

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant WM as WebSocket module
  participant OS as Native socket
  participant S as Server
  JS->>WM: new WebSocket with url and headers
  WM->>OS: open TCP and TLS, HTTP upgrade
  OS->>S: handshake
  S-->>OS: 101 Switching Protocols
  OS-->>WM: open
  WM-->>JS: onopen event
  S-->>OS: text frame
  OS-->>WM: message
  WM-->>JS: onmessage, JSON parse on JS thread
```

React Native-specific details:

- The constructor accepts a non-standard third argument with `headers`, so you can send `Authorization` on the handshake: `new WebSocket(url, protocols, { headers })`. Browsers cannot do this, so many backends expect the token in a query parameter or the first message instead.
- Ping and pong control frames are answered natively; JavaScript cannot send a protocol-level ping. If you need to detect a dead connection from the client, you send an **application-level** heartbeat message.
- Binary messages arrive as `ArrayBuffer` or `Blob` depending on `binaryType`.
- Message parsing (`JSON.parse`) runs on the JS thread, so a high-frequency stream competes with rendering.

### Why mobile sockets die

A socket that works on a laptop dies on a phone for reasons that have nothing to do with your code:

1. **Backgrounding.** iOS suspends the app a few seconds after it leaves the foreground; the JS thread stops and the OS closes the socket. Android keeps you alive longer but Doze and app standby cut network access.
2. **Network changes.** Moving from Wi-Fi to cellular changes the IP address; the TCP connection is dead, but neither side may notice until a write fails.
3. **Idle timeouts.** Carrier NAT and load balancers drop connections that are silent for 30 to 120 seconds.
4. **Half-open connections.** The phone thinks the socket is open, the server has already forgotten it. Without a heartbeat you wait minutes for TCP to give up.

So a production client treats the connection as something that **will** fail and has an explicit lifecycle.

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Connecting: start or foreground
  Connecting --> Open: onopen and auth ok
  Connecting --> Waiting: error or close
  Open --> Waiting: close or heartbeat timeout
  Waiting --> Connecting: backoff elapsed or network back
  Open --> Idle: background or logout
  Waiting --> Idle: background or logout
```

The rules that make it reliable:

- **Connect when it is useful, not always.** Open on foreground (and only on screens that need it if traffic is heavy), close on background. Reopen on `AppState` becoming `active` and when NetInfo reports connectivity again.
- **Heartbeat.** Send a small `ping` message every 15 to 30 seconds and expect a `pong`. If none arrives within a timeout, treat the connection as dead and reconnect. This also keeps NAT mappings alive.
- **Backoff with jitter.** Reconnect after 1, 2, 4, 8 seconds up to a cap, each with random jitter. Reset only after the connection has proved stable. Without jitter, a server restart causes every client to reconnect in the same second.
- **Resume, do not assume.** Messages sent while you were disconnected are gone from the socket. Each message carries a server-assigned, monotonically increasing **sequence number** (or event ID). On reconnect, the client sends the last sequence it processed; the server replays from there, or the client fetches the gap over REST.
- **Idempotent handling.** After a replay you may receive a message twice. Deduplicate by message ID or ignore sequences you have already applied.
- **Re-authenticate.** The access token may have expired while you were offline. Authenticate each new connection with a valid token, and handle an auth-failure close code by going through the refresh flow from the API layer topic before the next attempt.
- **Resubscribe.** The server forgets your subscriptions with the connection. The client keeps the list of active subscriptions and sends them again after every reconnect.

### Feeding a stream into React

A live map can receive dozens of location updates per second; a busy chat room hundreds of messages per minute. Calling `setState` for every message re-renders on every message. Patterns that scale:

- **Keep the stream outside React.** The socket lives in a service or store module (a Zustand store or a plain class with `subscribe`), not in a component, so navigation and re-renders do not recreate it.
- **Coalesce.** Buffer messages and flush to the store once per animation frame or every 100 to 250 ms. Ten location updates in one interval become one update with the latest position.
- **Subscribe narrowly.** Components select only the slice they render (`useStore((s) => s.rides[rideId])`), so a message for ride A does not re-render ride B. React's `useSyncExternalStore` is the primitive underneath most store libraries.
- **Move per-frame motion off the JS thread.** For a moving car marker, pass positions to the native map animation or a Reanimated shared value rather than re-rendering a React tree per frame (see the Reanimated and worklets topic).

### Server-sent events

SSE is a one-way stream over a normal HTTP response with `Content-Type: text/event-stream`. Each event is a block of `field: value` lines (`id`, `event`, `data`, `retry`) ended by a blank line. Browsers have `EventSource`, which reconnects automatically and sends `Last-Event-ID` so the server can resume. React Native has no built-in `EventSource`, so you use a library (`react-native-sse`), `expo/fetch` with a streaming body, or `XMLHttpRequest` with `onprogress` and a small parser. Whichever you choose, you still own reconnection on foreground and network changes.

SSE is a good fit for live status, notifications while the app is open, and streaming text responses. It is simpler to operate than WebSockets (ordinary HTTP infrastructure, HTTP/2 multiplexing) but cannot send client messages on the same channel.

### GraphQL from first principles

GraphQL is a query language and a server runtime. The server publishes a typed **schema**. The client sends a **document** describing exactly which fields it wants, and the response has exactly that shape.

- **Query**: read data. Usually sent as a `POST` to a single `/graphql` endpoint (or a `GET` for cacheable persisted queries).
- **Mutation**: change data and return the changed objects.
- **Subscription**: a long-lived operation where the server pushes results, typically over a WebSocket using the `graphql-ws` protocol (the older `subscriptions-transport-ws` protocol is deprecated), or over SSE.
- **Fragment**: a reusable selection of fields, ideally co-located with the component that renders them.

Why mobile teams like it: one request per screen instead of a waterfall of REST calls, no over-fetching on slow networks, a typed schema for code generation, and the ability to evolve fields without versioning endpoints. Costs: caching is harder than HTTP caching (everything is a `POST` to one URL), the client library is heavier, the server must guard against expensive queries (depth and complexity limits), and naive resolvers cause N+1 database queries.

**Persisted queries** solve two mobile problems at once: the app sends a hash instead of the full query text (less upload on slow networks), and in the strict form the server accepts only queries that were registered at build time, so attackers cannot send arbitrary expensive queries.

### The normalised cache

Apollo Client's `InMemoryCache` and urql's Graphcache do not store responses as blobs keyed by query. They **normalise**: every object with a `__typename` and an `id` is stored once under a key such as `Ride:42`, and query results become references to those entries.

```mermaid
flowchart LR
  Q1["Query: rideList"] --> R1["ref Ride:42"]
  Q1 --> R2["ref Ride:43"]
  Q2["Query: rideDetail id 42"] --> R1
  R1 --> E["Ride:42 status arriving"]
  M["Mutation result Ride:42 status cancelled"] --> E
```

Consequences:

- A mutation that returns the changed object with its `id` and changed fields **updates every query that references it automatically**. The list and the detail screen both show "cancelled" without refetching.
- A mutation that **adds or removes** an item does not change any list automatically, because the cache does not know which lists should contain the new object. You update the list yourself (`cache.modify` or `update`) or refetch.
- Objects without an `id` (or with a different key field) are stored inside their parent and cannot be shared. Configure `keyFields` in type policies for those types.
- Pagination needs a **field policy** that tells the cache how to merge pages (`keyArgs` and `merge`), or every page replaces the previous one.

**Fetch policies** decide when the network is used: `cache-first` (default; use the cache if complete), `cache-and-network` (show cached data, then update; good for mobile screens), `network-only` (always fetch, still write the cache), `no-cache`, and `cache-only`.

### Apollo, urql, Relay or TanStack Query

| | Apollo Client 4 | urql | Relay | TanStack Query with a GraphQL request function |
| --- | --- | --- | --- | --- |
| Cache | Normalised `InMemoryCache` | Document cache by default, normalised with Graphcache | Normalised store, compiler-driven | Per query key, not normalised |
| Size | Largest | Small core, add exchanges | Medium, needs a compiler step | Small |
| Learning curve | Moderate | Low | High: fragments everywhere, strict conventions | Low if you know TanStack Query |
| Subscriptions | `GraphQLWsLink` with `graphql-ws` | `subscriptionExchange` with `graphql-ws` | Built-in network layer | Manual |
| Best for | Most teams, rich cache control | Teams wanting a lighter client | Very large apps with strict data ownership per component | Apps where GraphQL is one API among many REST ones |

Apollo Client 4 (September 2025) changed things that interviewers who have used v3 may ask about: React hooks are imported from `@apollo/client/react`, `rxjs` became a peer dependency, the `uri` shortcut on the client was removed in favour of an explicit `HttpLink`, `ApolloError` was replaced by error classes such as `CombinedGraphQLErrors` and `ServerError` with static `.is()` checks, and link helpers moved to static methods (`ApolloLink.split`, `ApolloLink.from`) and classes (`ErrorLink`, `SetContextLink`).

## Code examples

### A resilient WebSocket client

```typescript
// realtime/socketClient.ts
type Status = 'idle' | 'connecting' | 'open' | 'waiting';

type ServerMessage =
  | { type: 'pong' }
  | { type: 'auth_ok' }
  | { type: 'event'; seq: number; channel: string; payload: unknown };   // seq counts per channel

type Listener = (channel: string, payload: unknown) => void;
// lastSeq: highest sequence applied, sent on reconnect so the server can replay. null: nothing seen yet.
type Subscription = { count: number; lastSeq: number | null };

export interface SocketOptions {
  url: string;
  // Gets the token the server has just rejected (or null), so it can refresh instead of returning it again.
  getToken: (rejectedToken: string | null) => Promise<string | null>;
  heartbeatMs?: number;
  maxBackoffMs?: number;
}

export class SocketClient {
  private ws: WebSocket | null = null;
  private status: Status = 'idle';
  private attempt = 0;
  private run = 0;                                       // changes on every connect and stop: outdates a slow getToken
  private rejectedToken: string | null = null;
  private channels = new Map<string, Subscription>();    // resubscribed after each reconnect
  private listeners = new Set<Listener>();
  private statusListeners = new Set<() => void>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private deadline: ReturnType<typeof setTimeout> | null = null;       // for auth_ok, later for each pong
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: SocketOptions) {}

  getStatus = () => this.status;                         // stable reference for useSyncExternalStore
  subscribeStatus = (listener: () => void) => {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  };

  onEvent(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribe(channel: string) {
    const sub = this.channels.get(channel) ?? { count: 0, lastSeq: null };
    this.channels.set(channel, sub);
    if (++sub.count === 1 && this.status === 'open') this.sendSubscribe(channel, sub);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (--sub.count > 0) return;                       // another screen still uses this channel
      this.channels.delete(channel);
      this.send({ type: 'unsubscribe', channel });
    };
  }

  start() {
    if (this.status !== 'idle' && this.status !== 'waiting') return;
    this.attempt = 0;
    void this.connect();
  }

  stop() {
    this.run += 1;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;                                      // its late onclose is ignored
    ws?.close(1000, 'client stop');
    this.setStatus('idle');
  }

  private async connect() {
    this.clearTimers();
    this.setStatus('connecting');
    const run = ++this.run;
    let token: string | null = null;
    try {
      token = await this.options.getToken(this.rejectedToken);
    } catch {
      // Handled like a failed connection below.
    }
    if (run !== this.run) return;                        // stopped (and maybe restarted) while we awaited
    if (!token) return this.scheduleReconnect();

    const ws = new WebSocket(this.options.url);
    this.ws = ws;
    this.deadline = setTimeout(() => this.drop(ws), 10_000);   // no auth_ok in time

    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));   // authenticate in the first message

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let message: ServerMessage;
      try {
        message = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;                                          // one bad frame must not stop the stream
      }
      switch (message.type) {
        case 'auth_ok':
          this.clearDeadline();
          this.rejectedToken = null;
          this.setStatus('open');
          // The new connection knows nothing: subscribe again, each channel from its last sequence.
          for (const [channel, sub] of this.channels) this.sendSubscribe(channel, sub);
          this.startHeartbeat(ws);
          break;
        case 'pong':
          this.clearDeadline();
          this.attempt = 0;                              // survived a heartbeat, so it is stable: reset backoff
          break;
        case 'event': {
          const sub = this.channels.get(message.channel);
          if (!sub || (sub.lastSeq !== null && message.seq <= sub.lastSeq)) return;   // duplicate after a replay
          sub.lastSeq = message.seq;
          for (const listener of this.listeners) {
            try {
              listener(message.channel, message.payload);
            } catch (e) {
              console.error('Socket listener failed', e);   // the other listeners still get the event
            }
          }
          break;
        }
      }
    };

    ws.onclose = (event) => {
      // 4401: application close code agreed with the server, token rejected.
      if (this.ws === ws && event.code === 4401) this.rejectedToken = token;
      this.drop(ws);
    };

    ws.onerror = () => {
      // onclose always follows onerror; reconnection is handled there.
    };
  }

  /** The one way a connection ends. Does not wait for onclose, which can take very long on a dead network. */
  private drop(ws: WebSocket) {
    if (this.ws !== ws) return;                          // an old socket closing late
    this.ws = null;
    ws.close();
    this.scheduleReconnect();
  }

  private scheduleReconnect() {
    this.clearTimers();
    this.setStatus('waiting');
    const cap = Math.min(this.options.maxBackoffMs ?? 30_000, 1_000 * 2 ** this.attempt);
    const delay = cap / 2 + Math.random() * (cap / 2);   // "equal jitter": never zero, still spread out
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => void this.connect(), delay);
  }

  /** Called when NetInfo reports the network is back: skip the remaining backoff. */
  reconnectNow() {
    if (this.status === 'waiting') void this.connect();
  }

  private startHeartbeat(ws: WebSocket) {
    this.heartbeatTimer = setInterval(() => {
      this.send({ type: 'ping' });
      this.deadline ??= setTimeout(() => this.drop(ws), 5_000);   // no pong: half-open connection
    }, this.options.heartbeatMs ?? 20_000);
  }

  private sendSubscribe(channel: string, sub: Subscription) {
    this.send({ type: 'subscribe', channel, resumeFrom: sub.lastSeq });
  }

  private send(message: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private clearDeadline() {
    if (this.deadline) clearTimeout(this.deadline);
    this.deadline = null;
  }

  private clearTimers() {
    this.clearDeadline();
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.heartbeatTimer = this.reconnectTimer = null;
  }

  private setStatus(status: Status) {
    if (this.status === status) return;
    this.status = status;
    for (const listener of this.statusListeners) listener();
  }
}
```

### Tying the socket to app lifecycle and connectivity

```typescript
// realtime/lifecycle.ts
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { SocketClient } from './socketClient';
import { getAccessToken, refreshAccessToken } from '../auth/refreshManager';
import { authStore } from '../auth/authStore';

export const socket = new SocketClient({
  url: 'wss://rt.example.com/v1',
  // A rejected token goes through the same single-flight refresh as HTTP.
  getToken: (rejected) =>
    rejected ? refreshAccessToken(() => authStore.getState().signOut(), rejected) : getAccessToken(),
});

export function bindSocketToLifecycle(): () => void {
  // Foreground: connect. Background: close cleanly; iOS would kill it anyway.
  const appStateSub = AppState.addEventListener('change', (state) => {
    if (state === 'active') socket.start();
    else if (state === 'background') socket.stop();
  });

  // Network back: do not wait for the remaining backoff delay.
  const unsubscribeNet = NetInfo.addEventListener((net) => {
    if (net.isConnected) socket.reconnectNow();
  });

  if (AppState.currentState === 'active') socket.start();

  return () => {
    appStateSub.remove();
    unsubscribeNet();
    socket.stop();
  };
}
```

Since React Native 0.89 the `useAppState()` hook gives components the current state without the listener boilerplate; a module-level service like this one keeps using `AppState.addEventListener`.

### Coalescing a high-frequency stream into a store

```typescript
// realtime/vehicleStore.ts
import { create } from 'zustand';
import { socket } from './lifecycle';

type Position = { lat: number; lng: number; heading: number; at: number };

interface VehicleState {
  positions: Record<string, Position>;
  applyBatch: (batch: Map<string, Position>) => void;
}

export const useVehicleStore = create<VehicleState>((set) => ({
  positions: {},
  applyBatch: (batch) =>
    set((state) => ({ positions: { ...state.positions, ...Object.fromEntries(batch) } })),
}));

// Buffer outside React; flush at most once per frame.
const pending = new Map<string, Position>();
let frameRequested = false;

socket.onEvent((channel, payload) => {
  if (!channel.startsWith('vehicle:')) return;
  const id = channel.slice('vehicle:'.length);
  pending.set(id, payload as Position);             // later updates for the same id overwrite earlier ones
  if (!frameRequested) {
    frameRequested = true;
    requestAnimationFrame(() => {
      frameRequested = false;
      const batch = new Map(pending);
      pending.clear();
      useVehicleStore.getState().applyBatch(batch);
    });
  }
});

// A marker re-renders only when its own vehicle moves.
export const useVehiclePosition = (id: string) => useVehicleStore((s) => s.positions[id]);
```

### Showing connection status with `useSyncExternalStore`

```tsx
// realtime/ConnectionBanner.tsx
import { useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { socket } from './lifecycle';

export function ConnectionBanner() {
  // React subscribes to the socket's status and re-renders only when it changes.
  const status = useSyncExternalStore(socket.subscribeStatus, socket.getStatus);
  if (status === 'open' || status === 'idle') return null;
  return (
    <View accessibilityRole="alert" style={{ padding: 8 }}>
      <Text>{status === 'connecting' ? 'Connecting…' : 'Reconnecting…'}</Text>
    </View>
  );
}
```

### A minimal SSE reader over `XMLHttpRequest`

```typescript
// realtime/sse.ts
export interface SseEvent { id?: string; event: string; data: string }

export function openSse(
  url: string,
  token: string,
  onEvent: (e: SseEvent) => void,
  onEnd: (status: number) => void,   // the stream ended or failed (0: network error): back off, then reopen
  lastEventId?: string,
) {
  const xhr = new XMLHttpRequest();
  let closed = false;
  let cursor = 0;          // how much of responseText we have already parsed
  let buffer = '';

  xhr.open('GET', url);
  xhr.setRequestHeader('Accept', 'text/event-stream');
  xhr.setRequestHeader('Authorization', `Bearer ${token}`);
  if (lastEventId) xhr.setRequestHeader('Last-Event-ID', lastEventId);   // server resumes after this id

  xhr.onprogress = () => {
    buffer += xhr.responseText.slice(cursor);
    cursor = xhr.responseText.length;
    // Events are separated by a blank line; servers may use \n or \r\n.
    let boundary: RegExpExecArray | null;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      const block = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      const event: SseEvent = { event: 'message', data: '' };
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith(':')) continue;                       // comment / keep-alive
        const [field, ...rest] = line.split(':');
        const value = rest.join(':').replace(/^ /, '');
        if (field === 'id') event.id = value;
        else if (field === 'event') event.event = value;
        else if (field === 'data') dataLines.push(value);
      }
      if (dataLines.length === 0) continue;                       // only a comment: nothing to deliver
      event.data = dataLines.join('\n');
      onEvent(event);
    }
  };
  xhr.onloadend = () => {
    if (!closed) onEnd(xhr.status);
  };

  xhr.send();
  return () => {
    closed = true;
    xhr.abort();
  };
}
```

The `responseText` grows for the life of the connection, so a long-lived stream should be closed and reopened periodically (with `Last-Event-ID`) to free memory, or use `expo/fetch` with a streaming body, which does not accumulate.

### Apollo Client 4 with HTTP, auth, errors and subscriptions

```typescript
// graphql/client.ts
import { ApolloClient, ApolloLink, HttpLink, InMemoryCache, CombinedGraphQLErrors } from '@apollo/client';
import { SetContextLink } from '@apollo/client/link/context';
import { ErrorLink } from '@apollo/client/link/error';
import { GraphQLWsLink } from '@apollo/client/link/subscriptions';
import { getMainDefinition, relayStylePagination } from '@apollo/client/utilities';
import { createClient } from 'graphql-ws';
import { getAccessToken } from '../auth/refreshManager';

const httpLink = new HttpLink({ uri: 'https://api.example.com/graphql' });

// Apollo Client 4: callback arguments are (prevContext, operation).
const authLink = new SetContextLink(async (prevContext) => {
  const token = await getAccessToken();
  return { headers: { ...prevContext.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } };
});

const errorLink = new ErrorLink(({ error, operation }) => {
  if (CombinedGraphQLErrors.is(error)) {
    for (const e of error.errors) console.warn(`[GraphQL] ${operation.operationName}: ${e.message}`);
  } else {
    console.warn(`[Network] ${operation.operationName}: ${error.message}`);
  }
});

let pongTimer: ReturnType<typeof setTimeout> | undefined;
const wsClient = createClient({
  url: 'wss://api.example.com/graphql',
  lazy: true,                                     // connect only when a subscription is active
  connectionParams: async () => ({ authorization: `Bearer ${await getAccessToken()}` }),
  keepAlive: 15_000,                              // sends a ping, but does not check that a pong comes back
  on: {
    ping: (received) => {
      if (!received) pongTimer = setTimeout(() => wsClient.terminate(), 5_000);   // dead connection: reconnect
    },
    pong: (received) => {
      if (received) clearTimeout(pongTimer);
    },
    closed: () => clearTimeout(pongTimer),
  },
  retryAttempts: Infinity,                        // the default is 5
  // The default wait doubles without a cap; cap it and add jitter.
  retryWait: (retries) =>
    new Promise((resolve) => setTimeout(resolve, 500 + Math.random() * Math.min(30_000, 1_000 * 2 ** retries))),
  // Fatal close codes, such as 4401 for a rejected token, still end the subscription with an error.
  shouldRetry: () => true,
});
const wsLink = new GraphQLWsLink(wsClient);

// Subscriptions go over the WebSocket, everything else over HTTP.
const transport = ApolloLink.split(
  ({ query }) => {
    const definition = getMainDefinition(query);
    return definition.kind === 'OperationDefinition' && definition.operation === 'subscription';
  },
  wsLink,
  ApolloLink.from([authLink, httpLink]),
);

export const apolloClient = new ApolloClient({
  link: ApolloLink.from([errorLink, transport]),
  cache: new InMemoryCache({
    typePolicies: {
      Query: {
        fields: {
          // Cursor-based connection: pages are merged instead of replaced.
          rides: relayStylePagination(['status']),
        },
      },
      Vehicle: { keyFields: ['plate'] },          // this type has no `id`, key it by plate
    },
  }),
  defaultOptions: {
    watchQuery: { fetchPolicy: 'cache-and-network' },   // show cache instantly, then refresh
  },
});
```

### Queries, mutations with optimistic updates, and subscriptions

```tsx
// features/rides/RideScreen.tsx
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useMutation, useQuery, useSubscription } from '@apollo/client/react';
import { Pressable, Text, View } from 'react-native';

type Ride = { __typename: 'Ride'; id: string; status: string; etaMinutes: number | null };

const RIDE_FIELDS = gql`
  fragment RideFields on Ride {
    id
    status
    etaMinutes
  }
`;

const RIDE_QUERY: TypedDocumentNode<{ ride: Ride }, { id: string }> = gql`
  query Ride($id: ID!) { ride(id: $id) { ...RideFields } }
  ${RIDE_FIELDS}
`;

const CANCEL_RIDE: TypedDocumentNode<{ cancelRide: Ride }, { id: string }> = gql`
  mutation CancelRide($id: ID!) { cancelRide(id: $id) { ...RideFields } }
  ${RIDE_FIELDS}
`;

const RIDE_UPDATED: TypedDocumentNode<{ rideUpdated: Ride }, { id: string }> = gql`
  subscription RideUpdated($id: ID!) { rideUpdated(id: $id) { ...RideFields } }
  ${RIDE_FIELDS}
`;

export function RideScreen({ rideId }: { rideId: string }) {
  const { data, error } = useQuery(RIDE_QUERY, { variables: { id: rideId } });

  // The subscription result has __typename and id, so Apollo writes it into Ride:<id>
  // and the query above re-renders with the new status. No manual wiring needed.
  useSubscription(RIDE_UPDATED, { variables: { id: rideId } });

  const [cancelRide, { loading: cancelling }] = useMutation(CANCEL_RIDE, {
    // Shown immediately; replaced by the server result, or rolled back on error.
    optimisticResponse: {
      cancelRide: { __typename: 'Ride', id: rideId, status: 'CANCELLED', etaMinutes: null },
    },
  });

  if (!data) return <Text>{error ? 'Could not load the ride.' : 'Loading…'}</Text>;

  return (
    <View>
      <Text>Status: {data.ride.status}</Text>
      <Pressable disabled={cancelling} onPress={() => cancelRide({ variables: { id: rideId } })}>
        <Text>Cancel ride</Text>
      </Pressable>
    </View>
  );
}
```

With GraphQL Code Generator (`client` preset), `gql` is replaced by a generated `graphql()` function that returns typed documents, so `data.ride.status` is typed from the schema without the hand-written `TypedDocumentNode` types above.

### Updating a list after a create mutation

```typescript
// features/rides/useRequestRide.ts
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useMutation } from '@apollo/client/react';

type RequestRideData = { requestRide: { __typename: 'Ride'; id: string; status: string; etaMinutes: number | null } };
type RequestRideVariables = { input: { pickup: string; dropoff: string } };

const REQUEST_RIDE: TypedDocumentNode<RequestRideData, RequestRideVariables> = gql`
  mutation RequestRide($input: RideInput!) {
    requestRide(input: $input) { id status etaMinutes }
  }
`;

export function useRequestRide() {
  return useMutation(REQUEST_RIDE, {
    update(cache, { data }) {
      const created = data?.requestRide;
      if (!created) return;
      // The cache cannot guess which lists should contain a new object: tell it.
      cache.modify({
        fields: {
          myActiveRides(existing: readonly { __ref: string }[] = []) {
            const ref = cache.identify(created);
            if (!ref || existing.some((r) => r.__ref === ref)) return existing;   // idempotent
            return [{ __ref: ref }, ...existing];
          },
        },
      });
    },
  });
}
```

### The same subscription setup in urql

```typescript
// graphql/urqlClient.ts
import { Client, cacheExchange, fetchExchange, subscriptionExchange } from 'urql';
import { createClient as createWsClient } from 'graphql-ws';

const ws = createWsClient({ url: 'wss://api.example.com/graphql', lazy: true });

export const urqlClient = new Client({
  url: 'https://api.example.com/graphql',
  exchanges: [
    cacheExchange,          // document cache; swap for @urql/exchange-graphcache to normalise
    fetchExchange,
    subscriptionExchange({
      forwardSubscription: (request) => ({
        subscribe: (sink) => ({ unsubscribe: ws.subscribe({ ...request, query: request.query ?? '' }, sink) }),
      }),
    }),
  ],
});
```

## Pitfalls and interview traps

> [!TRAP]
> "The WebSocket stays connected in the background." On iOS the app is suspended within seconds of leaving the foreground and its sockets are closed. Android cuts network access under Doze. Design for reconnect on foreground and use push notifications for anything that must reach a backgrounded app.

> [!TRAP]
> Reconnecting without resuming. A reconnect restores the pipe, not the messages sent while it was down. Without sequence numbers (or event IDs) and a replay or gap-fill over REST, users silently miss chat messages and status changes.

> [!WARNING]
> Reconnecting immediately and forever with no backoff. When the server restarts, every client reconnects in the same second, the server falls over again, and battery drains. Use exponential backoff with jitter and a cap, and reset it only after a stable connection.

> [!TRAP]
> Trusting `readyState === OPEN` as "connected". After a network change the socket can be half-open for minutes. Only an application-level heartbeat with a deadline tells you the connection actually works.

> [!WARNING]
> Calling `setState` for every socket message. A busy stream re-renders the screen many times per frame. Coalesce updates outside React and flush once per frame, and select narrowly from the store.

> [!TRAP]
> "The mutation succeeded but the list did not update, so Apollo is broken." Normalisation updates existing objects automatically, not list membership. Creating or deleting items needs `cache.modify`, an `update` function, or a refetch. Also check that the mutation returns the `id` and every changed field; if it returns only `{ success: true }`, nothing in the cache can change.

> [!TRAP]
> Paginated queries that replace instead of append. Without a field policy, `fetchMore` writes the new page over the old one under the same field. Configure `keyArgs` and `merge` (or `relayStylePagination` and `offsetLimitPagination` helpers).

> [!WARNING]
> Creating the WebSocket or the GraphQL client inside a component. Every re-mount opens a new connection and drops the cache. Create clients once at module level (or in a provider created once) and pass them down.

## Interview questions

### Q1. How do you choose between polling, SSE, WebSockets and push notifications for a mobile feature?

I start from three questions: how fresh must the data be, does the client need to send on the same channel, and must it reach the app when it is not in the foreground.

If seconds of staleness are fine and updates are rare, polling with a sensible interval (and only while the screen is visible) is the simplest and cheapest to run. If the server pushes frequently and the client mostly listens, SSE gives me a plain HTTP stream with event IDs for resume. If the client also sends at high frequency (chat typing indicators, a driver app sending locations, collaborative editing), a WebSocket. And for anything that must reach a suspended or killed app, push notifications, because no socket survives backgrounding on iOS.

In practice I combine them: a socket or SSE for the live screen, push for out-of-app events, and a REST fetch of authoritative state on foreground to repair whatever was missed.

### Q2. How is `WebSocket` implemented in React Native, and how does it differ from the browser?

It is a JavaScript `WebSocket` class backed by a native module: SocketRocket-based code on iOS and OkHttp's WebSocket on Android. The native side does the TCP and TLS connection, the HTTP upgrade, framing, and answers ping control frames. Each message is delivered as an event to the JavaScript thread, where `onmessage` runs and where any `JSON.parse` happens.

Differences from the browser: React Native accepts a third constructor argument with `headers`, so you can authenticate the handshake with an `Authorization` header, which browsers cannot; there are no browser-imposed origin rules; and JavaScript cannot send protocol-level pings, so liveness detection needs an application-level heartbeat. The lifecycle is also different: a browser tab rarely loses its process, while a phone app is suspended regularly.

### Q3. Walk me through what happens to an open WebSocket when the user switches to another app and comes back ten minutes later.

On iOS, after the app moves to the background, it gets a few seconds before suspension. The JS thread stops, and the OS tears the socket down. The server sees the connection close or, if the close is not clean, times it out later. Messages sent during those ten minutes are not delivered to this client.

When the user returns, `AppState` changes to `active`. My client reconnects: it gets a valid access token (the old one may have expired), opens the socket, authenticates, and resubscribes to its channels with the last sequence number it processed in each. The server replays the missed events from its log, or tells the client the gap is too large, in which case the client refetches the current state over REST and starts from the server's current sequence.

On Android the app may keep running longer, but Doze can cut network access, so I apply the same logic. I also close the socket deliberately on background: it saves battery and server resources and makes behaviour identical on both platforms.

### Q4. How do you implement reconnection correctly?

As a state machine with explicit states (idle, connecting, open, waiting) and a flag for whether the app currently wants a connection, so a stop during an `await` does not race a reconnect.

On close or error, I schedule a reconnect with exponential backoff with jitter: the cap doubles from one second up to around thirty, and the actual delay is randomised within it so thousands of clients do not reconnect simultaneously after a server restart. I reset the attempt counter only after the connection is authenticated and stable. Two events skip the remaining backoff: the app returning to the foreground and NetInfo reporting the network is back.

If the network is dead, `onclose` can take a long time, so a missed heartbeat drops the socket and schedules the reconnect without waiting for it.

After reconnecting I re-authenticate with a valid token and resubscribe to every active channel, each from its last processed sequence. I also ignore close events from stale sockets (an old socket's `onclose` arriving after a new one has opened), which otherwise schedules a second, duplicate connection.

### Q5. Why do you need an application-level heartbeat if TCP already has keep-alive?

Because the failures that matter on mobile are not detected quickly by TCP. When a phone switches networks or a carrier NAT drops an idle mapping, the socket can stay "open" on the device for minutes: `readyState` says `OPEN`, writes may even appear to succeed, but nothing arrives. TCP keep-alive intervals are typically far too long, and JavaScript cannot send WebSocket ping frames in React Native.

So the client sends a small `ping` message every 15 to 30 seconds and expects a `pong` within a few seconds. If the deadline passes, it closes the socket and reconnects. The heartbeat also keeps NAT and load balancer idle timers from expiring, which prevents some disconnects in the first place. The interval is a battery trade-off: shorter detects faster but wakes the radio more.

### Q6. How do you guarantee no messages are lost or duplicated across reconnects?

Over a single socket the delivery is effectively at most once: whatever was in flight when the connection died is gone. To get stronger guarantees, the protocol needs ordering and acknowledgement.

The server assigns each message in a stream a monotonically increasing sequence number and keeps a recent log. The client stores the highest sequence it has applied (persisted if it matters across launches). On reconnect it sends that number and the server replays everything after it. If the log no longer covers the gap, the server says so and the client refetches the current state over REST.

Replays and retries mean the client can see a message twice, so handling must be idempotent: ignore sequences at or below the last applied, or deduplicate by message ID. For client-to-server messages (sending a chat message), the client generates a message ID, keeps the message in an outbox until the server acknowledges it, and the server deduplicates by that ID. That is at-least-once delivery plus idempotency, which is effectively exactly-once processing.

### Q7. A live map receives 50 location updates per second and the app stutters. What do you do?

The stutter is almost certainly the JS thread: each update triggers a state update and a re-render of the map screen, plus JSON parsing, so the thread cannot keep up with frames.

First, coalesce: keep incoming positions in a buffer outside React, keeping only the latest position per vehicle, and flush every 100 to 250 ms. Fifty updates become four to ten flushes per second. (Flushing once per frame helps with bursts, but fifty evenly spaced updates would still cause up to fifty renders.) Second, narrow the re-render: store positions in an external store and have each marker subscribe only to its own vehicle, so one vehicle moving does not re-render the others. Third, move animation off the JS thread: give the native map component the target coordinate and let it animate the marker natively, or drive it with a Reanimated shared value. Finally, ask whether 50 per second is needed at all: the server can throttle to a few updates per second per vehicle, and the client can interpolate.

I would confirm with the React DevTools Profiler (render counts) and the Performance panel in React Native DevTools (JS thread busy time) before and after.

### Q8. What is GraphQL, and why do mobile teams choose it over REST?

GraphQL is a typed query language for APIs. The server publishes a schema of types and fields; the client sends a document listing exactly the fields it needs, and the response mirrors that shape. Reads are queries, writes are mutations, server pushes are subscriptions.

For mobile the benefits are concrete: a screen gets all its data in one round trip instead of a waterfall of REST calls, which matters on high-latency cellular networks; it receives only the fields it renders, which saves bandwidth and parsing time on the JS thread; the schema enables generated TypeScript types; and fields can be added and deprecated without versioning endpoints, which helps with old app versions in the wild.

The costs: HTTP caching does not work out of the box because everything is a `POST` to one URL, so the client needs its own cache; the client library is heavier; the server must protect itself against expensive queries; and a team new to it can build a slow backend through N+1 resolvers. I would not choose GraphQL for a small app with a handful of endpoints.

### Q9. How does Apollo's normalised cache work?

When a response arrives, Apollo walks it and splits out every object that has a `__typename` and an identifier, by default `id`. Each is stored once in a flat map under a key such as `Ride:42`, and the places where it appeared are replaced by references. Query results in the cache are trees of references.

The payoff is consistency: if the ride list query and the ride detail query both include `Ride:42`, and a later mutation or subscription returns `Ride:42` with a new status, the single entry changes and every watching query re-renders with the new value, with no refetch and no manual wiring.

The configuration that matters: `keyFields` in type policies for types identified by something other than `id` (or not identifiable at all, which embeds them in the parent); field policies with `keyArgs` and `merge` for pagination and for arguments that should or should not create separate cache entries; and `read` functions for derived or redirected fields. Most "Apollo cache bugs" are one of these three missing.

### Q10. A mutation adds a new comment, but the comment list does not show it. Why, and how do you fix it?

Because normalisation updates objects, not lists. The new `Comment:99` is written to the cache, but no list field references it: the cache cannot know that it belongs in `post(id: 7).comments`, or in which position, or under which filter arguments.

Options: in the mutation's `update` callback use `cache.modify` to add a reference to the right list field (and make the write idempotent so a subscription delivering the same comment does not duplicate it); use `refetchQueries` for the affected query, which is simpler but costs a round trip; or have the mutation return the parent (`post { id comments { ... } }`) so the list itself is in the response. For a chat or comment thread I combine an optimistic response with `cache.modify`, so the comment appears instantly, and the server result replaces the optimistic one.

### Q11. Compare Apollo Client, urql and Relay. Which would you choose for a large React Native app?

All three are mature. Apollo Client has the richest normalised cache and type policies, the largest community and good DevTools; it is also the heaviest, and v4 (September 2025) has a migration cost from v3 (hooks moved to `@apollo/client/react`, `rxjs` as a peer dependency, explicit `HttpLink`, new error classes). urql is smaller and modular through "exchanges"; its default cache is a document cache, and Graphcache adds normalisation when you need it. Relay is the most opinionated: a compiler enforces that every component declares its data with a fragment, which gives excellent performance and clear data ownership in huge codebases, at the cost of a steep learning curve and strict server conventions (global object identification, connections).

For a large app with many teams and a GraphQL-first backend designed for it, Relay's guarantees pay off. For most teams, Apollo is the pragmatic choice because people already know it and its cache is flexible. If GraphQL is a minor part of the API surface and the app already uses TanStack Query for REST, I would use TanStack Query with a small GraphQL request function and generated types, and accept a non-normalised cache.

### Q12. How are GraphQL subscriptions transported, and what changes on mobile?

Usually over a WebSocket using the `graphql-ws` protocol: the client opens the socket, sends a `connection_init` message with parameters such as the auth token, then a `subscribe` message per operation, and receives `next` messages with results. The older `subscriptions-transport-ws` protocol is deprecated, so client and server must agree on which one they speak. SSE-based transports (`graphql-sse`) are an alternative where WebSockets are problematic.

On mobile, everything from the WebSocket questions applies: the connection dies in the background, on network changes and on idle timeouts. With `graphql-ws` I enable `lazy` connections (connect only while a subscription is active), a `keepAlive` ping with a timer that terminates the socket when no pong comes back, unlimited retries with capped backoff, and `connectionParams` as an async function so each reconnect reads the current token. And I never rely on a subscription alone for correctness: on reconnect or foreground I refetch the queries that matter, because events during the gap are lost.

### Q13. What does this code do wrong?

```tsx
function Chat({ roomId }: { roomId: string }) {
  const [messages, setMessages] = useState<Message[]>([]);
  useEffect(() => {
    const ws = new WebSocket(`wss://chat.example.com/rooms/${roomId}`);
    ws.onmessage = (e) => setMessages([...messages, JSON.parse(e.data)]);
  }, [roomId]);
  return <MessageList messages={messages} />;
}
```

Three bugs and two design problems. First, the stale closure: `messages` inside `onmessage` is the value from the render in which the effect ran (`[]` after mounting), so each new message replaces the list with a single item. It needs the updater form, `setMessages((prev) => [...prev, msg])`. Second, no cleanup: changing `roomId` or unmounting leaves the old socket open, so you leak connections and receive messages from the old room into the new screen (and the old room's messages stay in state). The effect must return `() => ws.close()`. Third, no error or reconnect handling at all.

Design: the socket belongs in a service outside the component so it survives re-renders and can reconnect, resume and resubscribe; and history should load from the server (and local storage) with the socket only delivering new messages, deduplicated by ID.

### Q14. How do you handle authentication for a WebSocket or subscription connection?

Options: an `Authorization` header on the handshake (React Native supports headers in the `WebSocket` constructor), a token in the first message after open (`connection_init` params in `graphql-ws`), or a short-lived ticket in the URL obtained from a REST call. I prefer the first message or header over a query parameter, because URLs end up in proxy and server logs.

The important part is expiry. A socket can stay open longer than the access token lives. The server should either accept the token at connect time only and close with an agreed code when the session is revoked, or require periodic re-authentication over the socket. On the client, every new connection obtains a token through the same single-flight refresh used for HTTP, and an auth-failure close code triggers one refresh and reconnect, not an infinite loop.

### Q15. How would you implement optimistic UI for sending a chat message with GraphQL?

The user's message must appear instantly, survive a reconnect, and never duplicate.

The client generates a client ID (a UUID) for the message and calls the mutation with an `optimisticResponse` that includes a temporary object with that ID and a `pending` status. In `update`, I add a reference to the room's message list with `cache.modify`. Apollo renders the optimistic version immediately; when the server responds, the real object replaces the optimistic layer. If the mutation fails, Apollo removes the optimistic layer, and I keep the message in a local outbox with a "tap to retry" state instead of losing what the user typed.

The server uses the client ID as the message's `id` and deduplicates on it, so retrying after a timeout cannot create a second message. When the same message arrives back through the subscription, it has the same cache key, so the list update finds the existing reference and adds nothing.

### Q16. What are persisted queries and why do they matter on mobile?

Instead of sending the full query text with each request, the client sends a hash that identifies a query the server already knows. In the automatic variant, the client sends the hash first, and only if the server does not know it, sends the full text once so the server can store it. In the strict, allow-listed variant, the build pipeline registers every query the app contains, and the server rejects anything else.

On mobile the benefits are less upload on slow connections (some queries are several kilobytes of text), the possibility of `GET` requests that CDNs can cache, and, with the allow-list, security: an attacker who extracts the endpoint from the app cannot run arbitrary expensive queries. The trade-off is pipeline work: queries must be extracted at build time and registered before the app version ships, and the registry must keep old versions' queries for as long as those app versions are in use.

### Q17. How do you test realtime code?

I keep the protocol logic (state machine, backoff, sequence handling, deduplication) in plain TypeScript that takes a socket factory, so unit tests inject a fake socket and use Jest fake timers to step through heartbeats and backoff delays. Tests I always write: reconnect after close with increasing delays, heartbeat timeout forcing a reconnect, resume sends the last sequence, duplicates are ignored, stale `onclose` from an old socket is ignored, and `stop` during a pending `connect` does not leave a live socket.

For GraphQL screens, Apollo's `MockedProvider` (or MSW for HTTP) covers queries and mutations, and a mock link can emit subscription results. End-to-end, I run against a staging server and use network conditioning on devices (Network Link Conditioner on iOS, emulator network controls on Android) to test switching networks and backgrounding, which unit tests cannot reproduce.

### Q18. You are designing the realtime layer for a ride-hailing app with millions of users. What are the key decisions?

Transport: a WebSocket per foreground session, carrying both directions (rider receives driver location and status; the driver app sends location). For riders, SSE would also work and is cheaper to operate. Push notifications for state changes when the app is not in the foreground.

Protocol: channels per ride, server-assigned sequence numbers per channel, client resume from the last sequence, server-side event log with a bounded window and a REST fallback for larger gaps; idempotent client handling. Location updates are lossy by design (only the latest matters), while status changes are reliable (must not be missed).

Client: one socket service outside React with a state machine, backoff with jitter, heartbeat, foreground and network triggers, token refresh on reconnect; updates coalesced per frame into a store; marker animation on the native side. Battery: lower location frequency when the map is not visible, close the socket on background.

Server and operations: stateless connection gateways behind a load balancer, with a pub/sub backbone so any gateway can deliver any channel; connection draining during deploys so clients do not reconnect all at once; metrics on connection counts, reconnect rate and message lag. The full walk-through is in the ride-hailing live tracking system design topic.

> [!SENIOR]
> I would also write down which messages are allowed to be lost. Treating every location ping as reliable makes the protocol and the server much more expensive; treating a "ride cancelled" event as lossy produces support tickets. Splitting the two classes explicitly is the decision that keeps the system both cheap and correct.

## Problem solving

### Problem 1: Backoff schedule with jitter

Write `nextDelay(attempt, baseMs, capMs)` that returns an exponential backoff delay with "full jitter", and explain why jitter matters.

#### Solution

```typescript
export function nextDelay(attempt: number, baseMs = 1_000, capMs = 30_000): number {
  // Exponential ceiling: 1 s, 2 s, 4 s, 8 s, ... capped.
  const ceiling = Math.min(capMs, baseMs * 2 ** attempt);
  // Full jitter: any value between 0 and the ceiling.
  return Math.floor(Math.random() * ceiling);
}

// attempt 0 -> below 1000 ms, attempt 3 -> below 8000 ms, attempt 10 -> below 30000 ms
```

Without jitter, every client that lost its connection at the same moment (a server deploy) retries at exactly the same moments, producing synchronised spikes that can take the server down again. Randomising spreads reconnections evenly over the window. "Full jitter" can produce very short delays; "equal jitter" (half the ceiling plus a random half) guarantees a minimum wait if immediate retries are undesirable.

### Problem 2: Ordered, deduplicated message application

Messages for a channel arrive with `seq` numbers but can arrive out of order or twice after a replay. Write a buffer that applies messages strictly in sequence, holds early ones until the gap is filled, ignores duplicates, and asks for a resync when the gap is older than a limit.

#### Solution

```typescript
export class SequencedApplier<T> {
  private lastApplied: number;
  private pending = new Map<number, T>();

  constructor(
    startAfter: number,
    private readonly apply: (message: T) => void,
    private readonly requestResync: (fromSeq: number) => void,
    private readonly maxBuffered = 200,
  ) {
    this.lastApplied = startAfter;
  }

  receive(seq: number, message: T) {
    if (seq <= this.lastApplied || this.pending.has(seq)) return;   // duplicate
    this.pending.set(seq, message);

    // Apply every contiguous message we now have.
    while (this.pending.has(this.lastApplied + 1)) {
      const next = this.lastApplied + 1;
      const nextMessage = this.pending.get(next)!;
      this.pending.delete(next);
      this.lastApplied = next;            // advance first: one message that throws must not block the rest
      this.apply(nextMessage);
    }

    // A gap we are unlikely to fill from the live stream: ask the server.
    if (this.pending.size > this.maxBuffered) {
      this.pending.clear();
      this.requestResync(this.lastApplied);
    }
  }

  /** The server cannot fill the gap: after loading a snapshot, continue from its sequence. */
  resetTo(seq: number) {
    this.lastApplied = seq;
    this.pending.clear();
  }
}
```

In production I would also start a short timer when a gap appears and request the missing range if it is not filled within, say, two seconds, rather than waiting for the buffer limit: in a quiet channel the limit may never be reached and the held messages would never show.

### Problem 3: Pagination field policy

A `feed(after: String, first: Int, filter: FeedFilter)` field returns `{ items: [Post], nextCursor: String }`. Pages replace each other when calling `fetchMore`, and switching filters shows posts from the previous filter. Write the type policy.

#### Solution

```typescript
import { InMemoryCache } from '@apollo/client';

type FeedPage = { __typename: 'FeedPage'; items: readonly { __ref: string }[]; nextCursor: string | null };

export const cache = new InMemoryCache({
  typePolicies: {
    Query: {
      fields: {
        feed: {
          // Separate cache entries per filter, but NOT per cursor or page size.
          keyArgs: ['filter'],
          merge(existing: FeedPage | undefined, incoming: FeedPage, { args }) {
            // First page (no cursor) or a refresh replaces the list.
            if (!existing || !args?.after) return incoming;
            const seen = new Set(existing.items.map((item) => item.__ref));
            return {
              ...incoming,
              items: [...existing.items, ...incoming.items.filter((item) => !seen.has(item.__ref))],
            };
          },
        },
      },
    },
  },
});
```

`keyArgs: ['filter']` fixes the mixing: each filter value gets its own cache entry, while `after` and `first` are excluded so pages of the same filter merge into one entry. The `merge` function appends and deduplicates by reference, which also protects against a post shifting between pages when new posts are inserted at the top.

## Recap

- Pick transports per need: polling for rare updates, SSE for server-to-client streams, WebSockets for bidirectional traffic, push notifications for anything that must reach a backgrounded app, plus a REST refetch on foreground.
- React Native's `WebSocket` is native (SocketRocket-based on iOS, OkHttp on Android), accepts handshake `headers`, answers pings natively, and delivers messages to the JS thread.
- Mobile sockets die on background, network switches and idle timeouts: run an explicit state machine, close on background, reconnect on foreground and network return.
- Reliability needs backoff with jitter, an application-level heartbeat, a valid token per connection, resubscription, sequence numbers with resume, and idempotent handling.
- Coalesce high-frequency streams outside React, flush per frame, and select narrowly; animate moving markers natively.
- React Native has no built-in `EventSource`: use a library, `expo/fetch` streaming or XHR `onprogress`.
- GraphQL gives one round trip per screen and typed codegen; the normalised cache (`__typename` plus `id`) updates objects everywhere, but list membership and pagination need `update`, `cache.modify` and field policies.
- Apollo Client 4 moved hooks to `@apollo/client/react`, requires `rxjs`, uses an explicit `HttpLink`, and replaces `ApolloError` with `CombinedGraphQLErrors` and `ServerError`.
- Subscriptions use the `graphql-ws` protocol; configure lazy connect, keep-alive with a pong deadline and capped retries, and never rely on them alone for correctness.
