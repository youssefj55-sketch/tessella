import { describe, expect, it, vi } from "vitest";
import { clock, current, pickFormat, Recording, type RecorderDeps } from "../src/ui/recorder";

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
    makeRecorder: () => rec as unknown as MediaRecorder,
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
