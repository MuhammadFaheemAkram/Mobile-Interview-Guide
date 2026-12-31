/**
 * The reader's own voice in a mock interview. Recordings stay in this browser: they go into its database
 * and are never sent anywhere. Only the last interview is kept. Everything here may fail, on an old browser
 * or without a microphone, and the interview then goes on without it.
 */
import { useSyncExternalStore } from 'react';

export type MicState =
  /** Not in use. */
  | 'off'
  /** The browser is asking the reader. */
  | 'asking'
  | 'on'
  /** The reader or the browser said no. */
  | 'refused'
  /** This device has none. */
  | 'missing'
  /** It was there and went away, or it could not start. */
  | 'lost';

let stream: MediaStream | null = null;
let state: MicState = 'off';
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function setState(next: MicState) {
  if (state === next) return;
  state = next;
  listeners.forEach((listener) => listener());
}

export const useMic = () => useSyncExternalStore(subscribe, () => state, () => state);
export const micState = () => state;

export const canRecord = () => typeof MediaRecorder !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';

export async function openMic(): Promise<void> {
  if (state === 'on' || state === 'asking') return;
  setState('asking');
  let next: MediaStream;
  try {
    next = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (error) {
    const name = (error as Error)?.name;
    setState(name === 'NotAllowedError' || name === 'SecurityError' ? 'refused' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'lost');
    return;
  }
  // The reader changed their mind while the browser was asking.
  if ((state as MicState) !== 'asking') return next.getTracks().forEach((track) => track.stop());
  stream = next;
  // A phone call, a pulled headset, or the reader taking the permission back.
  next.getAudioTracks().forEach((track) =>
    track.addEventListener('ended', () => {
      if (stream !== next) return;
      void endAnswer();
      stream = null;
      setState('lost');
    }),
  );
  setState('on');
}

export function closeMic() {
  void endAnswer();
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  setState('off');
}

/** Calls back with how loud it is, from 0 to 1, until the returned function is called. */
export function watchLevel(onLevel: (level: number) => void): () => void {
  let context: AudioContext | undefined;
  let frame = 0;
  try {
    if (!stream) return () => undefined;
    context = new AudioContext();
    void context.resume().catch(() => undefined);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    let shown = 0;
    const draw = () => {
      analyser.getByteTimeDomainData(samples);
      const loud = Math.sqrt(samples.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / samples.length);
      // Speech is quiet on this scale, and the bar should fall slower than it rises.
      shown = Math.max(Math.min(1, loud * 6), shown * 0.9);
      onLevel(shown);
      frame = requestAnimationFrame(draw);
    };
    draw();
  } catch {
    /* the bar is only a comfort */
  }
  return () => {
    cancelAnimationFrame(frame);
    void context?.close().catch(() => undefined);
  };
}

// ---- Recording --------------------------------------------------------------------------------

/** Good enough for a voice: half an hour takes about 7 MB. */
const BITS = 32_000;

/** A kind that this browser can write and also play. */
function pickType(): string | undefined {
  const player = document.createElement('audio');
  return ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((type) => MediaRecorder.isTypeSupported(type) && player.canPlayType(type) !== '');
}

interface Running {
  key: string;
  recorder: MediaRecorder;
  chunks: Blob[];
  /** Time recorded before the last pause, and when it went on. */
  ms: number;
  since: number | null;
}
let running: Running | null = null;

/** Where one answer is kept: the interview, the question, and 0 for the answer or the number of the follow-up. */
export const voiceKey = (mock: number, item: number, part: number) => `${mock}/${item}/${part}`;

export function beginAnswer(key: string) {
  if (running?.key === key || state !== 'on' || !stream) return;
  void endAnswer();
  try {
    const mimeType = pickType();
    const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: BITS });
    const own: Running = { key, recorder, chunks: [], ms: 0, since: performance.now() };
    recorder.addEventListener('dataavailable', (event) => event.data.size > 0 && own.chunks.push(event.data));
    recorder.start();
    running = own;
  } catch {
    closeMic();
    setState('lost');
  }
}

export function pauseAnswer(paused: boolean) {
  if (!running) return;
  try {
    if (paused && running.recorder.state === 'recording') {
      running.recorder.pause();
      running.ms += performance.now() - (running.since ?? performance.now());
      running.since = null;
    } else if (!paused && running.recorder.state === 'paused') {
      running.recorder.resume();
      running.since = performance.now();
    }
  } catch {
    /* it stops with the answer at the latest */
  }
}

/** Shorter than this is a tap on the button and no answer. */
const SHORTEST = 1000;

/** Ends the recording of the answer that is running, and keeps it. */
export function endAnswer(): Promise<void> {
  const own = running;
  running = null;
  if (!own) return Promise.resolve();
  const ms = own.ms + (own.since === null ? 0 : performance.now() - own.since);
  return new Promise((resolve) => {
    const keep = () => {
      if (ms < SHORTEST || !own.chunks.length) return resolve();
      const blob = new Blob(own.chunks, { type: own.recorder.mimeType || own.chunks[0].type });
      void saveVoice(own.key, blob, Math.round(ms)).then(resolve);
    };
    if (own.recorder.state === 'inactive') return keep();
    own.recorder.addEventListener('stop', keep, { once: true });
    try {
      own.recorder.stop();
    } catch {
      keep();
    }
  });
}

// ---- Storage ----------------------------------------------------------------------------------

export interface Voice {
  url: string;
  ms: number;
}

/** Bytes and not a Blob, because some versions of Safari can't keep a Blob in their database. */
interface Stored {
  bytes: ArrayBuffer;
  type: string;
  ms: number;
}

/** What is here since the page opened. It also serves browsers whose database is closed, as in some private windows. */
let voices: ReadonlyMap<string, Voice> = new Map();
const voiceListeners = new Set<() => void>();
function setVoices(next: ReadonlyMap<string, Voice>) {
  voices = next;
  voiceListeners.forEach((listener) => listener());
}

/** The recordings of the last interview, by their key. */
export const useVoices = () =>
  useSyncExternalStore(
    (listener) => {
      voiceListeners.add(listener);
      return () => voiceListeners.delete(listener);
    },
    () => voices,
    () => voices,
  );

const STORE = 'voice';

function withStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('mig-voice', 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result;
      try {
        const change = database.transaction(STORE, mode);
        const request = work(change.objectStore(STORE));
        change.oncomplete = () => {
          database.close();
          resolve(request.result);
        };
        change.onabort = change.onerror = () => {
          database.close();
          reject(change.error);
        };
      } catch (error) {
        database.close();
        reject(error);
      }
    };
  });
}

/** One answer can have more than one recording, when the microphone was switched off and on in between. */
export function takesOf(all: ReadonlyMap<string, Voice>, key: string): Voice[] {
  const takes: Voice[] = [];
  for (let take = all.get(key); take; take = all.get(`${key}/${takes.length + 1}`)) takes.push(take);
  return takes;
}

async function saveVoice(answer: string, blob: Blob, ms: number) {
  const before = takesOf(voices, answer).length;
  const key = before ? `${answer}/${before + 1}` : answer;
  setVoices(new Map(voices).set(key, { url: URL.createObjectURL(blob), ms }));
  try {
    const stored: Stored = { bytes: await blob.arrayBuffer(), type: blob.type, ms };
    await withStore('readwrite', (store) => store.put(stored, key));
  } catch {
    /* it can still be played until the page closes */
  }
}

/** Brings back what was recorded in this interview before the page was closed. */
export async function loadVoices(mock: number) {
  try {
    const mine = IDBKeyRange.bound(`${mock}/`, `${mock}/\uffff`);
    const [keys, list] = await Promise.all([withStore('readonly', (store) => store.getAllKeys(mine)), withStore<Stored[]>('readonly', (store) => store.getAll(mine))]);
    const next = new Map(voices);
    keys.forEach((key, index) => {
      const { bytes, type, ms } = list[index];
      if (!next.has(String(key))) next.set(String(key), { url: URL.createObjectURL(new Blob([bytes], { type })), ms });
    });
    if (next.size > voices.size) setVoices(next);
  } catch {
    /* nothing was kept, or it can't be read */
  }
}

/** Deletes every recording on this device. */
export async function clearVoices() {
  voices.forEach(({ url }) => URL.revokeObjectURL(url));
  setVoices(new Map());
  try {
    await withStore('readwrite', (store) => store.clear());
  } catch {
    /* there was nothing to delete */
  }
}
