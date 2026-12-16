// The audio recorder: records the microphone into the vault's attachment
// folder and links the recording in the note. Nothing leaves the computer.

import { t } from "../i18n";
import { h } from "./dom";

const TYPES: [string, string][] = [
  ["audio/webm;codecs=opus", "webm"],
  ["audio/ogg;codecs=opus", "ogg"],
  ["audio/webm", "webm"],
  ["audio/ogg", "ogg"],
  ["audio/mp4", "m4a"],
  // Without any encoder in the webview, uncompressed sound recorded through Web Audio.
  ["audio/wav", "wav"],
];

/** The first format the webview can record, with its file extension. */
export function pickFormat(supported: (type: string) => boolean): { type: string; ext: string } | null {
  for (const [type, ext] of TYPES) if (supported(type)) return { type, ext };
  return null;
}

/** "1:05", "12:00", "1:02:03". */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** Encodes mono samples (-1 to 1) as a 16-bit PCM WAV file. */
export function encodeWav(chunks: Float32Array[], rate: number): Uint8Array<ArrayBuffer> {
  const count = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(44 + count * 2);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + count * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true); // size of the format block
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // one channel
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // bytes per second
  v.setUint16(32, 2, true); // bytes per sample frame
  v.setUint16(34, 16, true); // bits per sample
  text(36, "data");
  v.setUint32(40, count * 2, true);
  let at = 44;
  for (const c of chunks) {
    for (const x of c) {
      const s = Math.max(-1, Math.min(1, x));
      v.setInt16(at, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      at += 2;
    }
  }
  return out;
}

/** The part of MediaRecorder the recorder uses. */
export interface RecorderLike extends EventTarget {
  readonly state: string;
  start(timeslice?: number): void;
  stop(): void;
}

/** Records the microphone through Web Audio into a WAV file, for a webview
 * without any audio encoder: same events as MediaRecorder, one chunk at the end. */
class PcmRecorder extends EventTarget implements RecorderLike {
  state: "inactive" | "recording" = "inactive";
  private ctx: AudioContext | null = null;
  private chunks: Float32Array[] = [];
  private nodes: AudioNode[] = [];
  constructor(private stream: MediaStream) {
    super();
  }
  start(): void {
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(this.stream);
    const tap = ctx.createScriptProcessor(4096, 1, 1);
    tap.onaudioprocess = (e) => {
      if (this.state === "recording") this.chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };
    // The tap only runs while connected to the output; it writes silence there.
    source.connect(tap);
    tap.connect(ctx.destination);
    this.ctx = ctx;
    this.nodes = [source, tap];
    this.state = "recording";
  }
  stop(): void {
    if (this.state === "inactive") return;
    this.state = "inactive";
    for (const n of this.nodes) n.disconnect();
    const rate = this.ctx?.sampleRate ?? 48000;
    void this.ctx?.close();
    const e = new Event("dataavailable") as Event & { data: Blob };
    e.data = new Blob([encodeWav(this.chunks, rate)], { type: "audio/wav" });
    this.chunks = [];
    this.dispatchEvent(e);
    this.dispatchEvent(new Event("stop"));
  }
}

export interface RecorderDeps {
  /** Lets the next microphone request through (the app refuses all others). */
  arm(on: boolean): Promise<void>;
  getUserMedia(c: MediaStreamConstraints): Promise<MediaStream>;
  makeRecorder(stream: MediaStream, type: string): RecorderLike;
  supported(type: string): boolean;
  now(): number;
}

export interface RecorderHost {
  /** Saves the recording next to the note and returns the link to insert. */
  save(ext: string, bytes: Uint8Array): Promise<string>;
  insert(link: string): void;
  notice(text: string, kind?: "info" | "error"): void;
}

export function browserDeps(arm: (on: boolean) => Promise<void>): RecorderDeps {
  return {
    arm,
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
    makeRecorder: (stream, type) => (type === "audio/wav" ? new PcmRecorder(stream) : new MediaRecorder(stream, { mimeType: type })),
    supported: (type) =>
      type === "audio/wav" ? typeof AudioContext !== "undefined" && typeof AudioContext.prototype.createScriptProcessor === "function" : typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type),
    now: () => Date.now(),
  };
}

let active: Recording | null = null;

/** The recording under way, if any. */
export function current(): Recording | null {
  return active;
}

export class Recording {
  readonly el: HTMLElement;
  private chunks: Blob[] = [];
  private started = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private keep = true;
  private time: HTMLElement;

  private constructor(
    private rec: RecorderLike,
    private stream: MediaStream,
    private ext: string,
    private deps: RecorderDeps,
    private host: RecorderHost,
  ) {
    this.time = h("span", { class: "recorder-time" }, "0:00");
    const stop = h("button", { type: "button", class: "primary", onclick: () => this.stop() }, t("recorder.stop"));
    const cancel = h("button", { type: "button", onclick: () => this.cancel() }, t("common.cancel"));
    this.el = h("div", { class: "recorder", role: "region", "aria-label": t("recorder.label") }, h("span", { class: "recorder-dot", "aria-hidden": "true" }), h("span", { role: "status" }, t("recorder.on")), this.time, stop, cancel);
    rec.addEventListener("dataavailable", (e) => {
      const data = (e as BlobEvent).data;
      if (data.size) this.chunks.push(data);
    });
    rec.addEventListener("stop", () => void this.finish());
  }

  /** Asks for the microphone and starts recording. Returns null when that is not possible. */
  static async start(deps: RecorderDeps, host: RecorderHost): Promise<Recording | null> {
    if (active) return active;
    const format = pickFormat(deps.supported);
    if (!format) {
      host.notice(t("recorder.unsupported"), "error");
      return null;
    }
    let stream: MediaStream;
    try {
      await deps.arm(true);
      stream = await deps.getUserMedia({ audio: true, video: false });
    } catch (e) {
      await deps.arm(false).catch(() => undefined);
      host.notice(t("recorder.denied", { error: e instanceof Error ? e.message : String(e) }), "error");
      return null;
    }
    await deps.arm(false).catch(() => undefined);
    const r = new Recording(deps.makeRecorder(stream, format.type), stream, format.ext, deps, host);
    active = r;
    document.body.append(r.el);
    r.started = deps.now();
    r.rec.start(1000);
    r.timer = setInterval(() => r.tick(), 500);
    r.el.querySelector<HTMLElement>("button")?.focus();
    return r;
  }

  private tick(): void {
    this.time.textContent = clock(this.deps.now() - this.started);
  }

  stop(): void {
    if (this.rec.state !== "inactive") this.rec.stop();
  }

  cancel(): void {
    this.keep = false;
    this.stop();
  }

  private async finish(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    for (const track of this.stream.getTracks()) track.stop();
    this.el.remove();
    active = null;
    if (!this.keep) return;
    const blob = new Blob(this.chunks, { type: this.chunks[0]?.type || "audio/webm" });
    if (!blob.size) {
      this.host.notice(t("recorder.empty"), "error");
      return;
    }
    try {
      const link = await this.host.save(this.ext, new Uint8Array(await blob.arrayBuffer()));
      this.host.insert(link);
      this.host.notice(t("recorder.saved", { time: clock(this.deps.now() - this.started) }));
    } catch (e) {
      this.host.notice(t("recorder.failed", { error: e instanceof Error ? e.message : String(e) }), "error");
    }
  }
}
