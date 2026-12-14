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

export interface RecorderDeps {
  /** Lets the next microphone request through (the app refuses all others). */
  arm(on: boolean): Promise<void>;
  getUserMedia(c: MediaStreamConstraints): Promise<MediaStream>;
  makeRecorder(stream: MediaStream, type: string): MediaRecorder;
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
    makeRecorder: (stream, type) => new MediaRecorder(stream, { mimeType: type }),
    supported: (type) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type),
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
    private rec: MediaRecorder,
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
      if (e.data.size) this.chunks.push(e.data);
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
