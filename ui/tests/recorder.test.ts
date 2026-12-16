import { describe, expect, it, vi } from "vitest";
import { clock, current, encodeWav, pickFormat, Recording, type RecorderDeps } from "../src/ui/recorder";

class FakeRecorder extends EventTarget {
  state: "inactive" | "recording" = "inactive";
  start = vi.fn(() => {
    this.state = "recording";
  });
  stop(): void {
    this.state = "inactive";
    const e = new Event("dataavailable") as Event & { data: Blob };
    e.data = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/ogg" });
    this.dispatchEvent(e);
    this.dispatchEvent(new Event("stop"));
  }
}

function deps(over: Partial<RecorderDeps> = {}) {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const rec = new FakeRecorder();
  let t = 1000;
  const d: RecorderDeps = {
    arm: vi.fn(async () => {}),
    getUserMedia: vi.fn(async () => stream),
    makeRecorder: () => rec,
    supported: (type) => type === "audio/ogg;codecs=opus",
    now: () => (t += 65_000),
    ...over,
  };
  return { d, rec, track };
}

const host = () => ({ save: vi.fn(async (ext: string) => `![[Recording.${ext}]]`), insert: vi.fn(), notice: vi.fn() });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("audio recorder", () => {
  it("picks the first format the webview supports", () => {
    expect(pickFormat((x) => x === "audio/ogg")).toEqual({ type: "audio/ogg", ext: "ogg" });
    expect(pickFormat(() => true)).toEqual({ type: "audio/webm;codecs=opus", ext: "webm" });
    expect(pickFormat(() => false)).toBeNull();
    // Without an encoder, uncompressed sound through Web Audio.
    expect(pickFormat((x) => x === "audio/wav")).toEqual({ type: "audio/wav", ext: "wav" });
  });

  it("writes 16-bit mono WAV that players read", () => {
    const wav = encodeWav([new Float32Array([0, 1]), new Float32Array([-1, 0.5, 2])], 48000);
    const v = new DataView(wav.buffer);
    const text = (at: number, n: number) => String.fromCharCode(...wav.slice(at, at + n));
    expect(wav.length).toBe(44 + 5 * 2);
    expect(text(0, 4)).toBe("RIFF");
    expect(v.getUint32(4, true)).toBe(wav.length - 8);
    expect(text(8, 8)).toBe("WAVEfmt ");
    expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint32(28, true), v.getUint16(32, true), v.getUint16(34, true)]).toEqual([1, 1, 48000, 96000, 2, 16]);
    expect(text(36, 4)).toBe("data");
    expect(v.getUint32(40, true)).toBe(10);
    // Samples are scaled and clipped.
    expect([0, 1, 2, 3, 4].map((i) => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 16383, 32767]);
  });

  it("formats the elapsed time", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(65_400)).toBe("1:05");
    expect(clock(3_723_000)).toBe("1:02:03");
  });

  it("arms the microphone for one request, records, saves and links", async () => {
    const { d, rec, track } = deps();
    const hst = host();
    const r = await Recording.start(d, hst);
    expect(r).not.toBeNull();
    expect(d.arm).toHaveBeenNthCalledWith(1, true);
    expect(d.arm).toHaveBeenLastCalledWith(false);
    expect(d.getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
    expect(rec.start).toHaveBeenCalled();
    expect(current()).toBe(r);
    expect(document.querySelector(".recorder")).not.toBeNull();
    r!.stop();
    await flush();
    await flush();
    expect(track.stop).toHaveBeenCalled();
    expect(hst.save).toHaveBeenCalledWith("ogg", new Uint8Array([1, 2, 3]));
    expect(hst.insert).toHaveBeenCalledWith("![[Recording.ogg]]");
    expect(current()).toBeNull();
    expect(document.querySelector(".recorder")).toBeNull();
  });

  it("cancel keeps nothing", async () => {
    const { d } = deps();
    const hst = host();
    const r = await Recording.start(d, hst);
    r!.cancel();
    await flush();
    expect(hst.save).not.toHaveBeenCalled();
    expect(current()).toBeNull();
  });

  it("reports a refused microphone and disarms", async () => {
    const { d } = deps({ getUserMedia: vi.fn(async () => Promise.reject(new Error("NotAllowedError"))) });
    const hst = host();
    expect(await Recording.start(d, hst)).toBeNull();
    expect(d.arm).toHaveBeenLastCalledWith(false);
    expect(hst.notice.mock.calls[0]![0]).toContain("NotAllowedError");
    expect(current()).toBeNull();
  });

  it("says so when no format can be recorded", async () => {
    const { d } = deps({ supported: () => false });
    const hst = host();
    expect(await Recording.start(d, hst)).toBeNull();
    expect(d.getUserMedia).not.toHaveBeenCalled();
    expect(hst.notice).toHaveBeenCalledWith(expect.stringContaining("GStreamer"), "error");
  });
});
