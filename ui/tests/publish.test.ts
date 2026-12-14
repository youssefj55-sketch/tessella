import { afterEach, describe, expect, it, vi } from "vitest";
import { setInvoker, type PublishOptions, type VaultSettings } from "../src/api";
import { closeModal } from "../src/ui/modal";
import { openPublishDialog, reportText, type PublishHost } from "../src/ui/publish";

const flush = async (ms = 250) => {
  await vi.advanceTimersByTimeAsync(ms);
};

function settings(): VaultSettings {
  return { publishDir: "/srv/site", publish: { title: "Mon site" } } as unknown as VaultSettings;
}

function host(over: Partial<PublishHost> = {}): PublishHost & { saved: VaultSettings[] } {
  const saved: VaultSettings[] = [];
  return {
    saved,
    pickFolder: async () => "/home/me/www",
    vaultSettings: () => settings(),
    saveVaultSettings: async (v) => void saved.push(v),
    noteNames: () => ["Home", "Blog/Post"],
    ...over,
  };
}

function dialog(): HTMLElement {
  const box = document.querySelector<HTMLElement>(".publish-form");
  if (!box) throw new Error("no dialog");
  return box;
}

const go = () => [...dialog().querySelectorAll("button")].find((b) => b.classList.contains("primary")) as HTMLButtonElement;

describe("publish dialog", () => {
  afterEach(() => {
    closeModal();
    vi.useRealTimers();
  });

  it("previews the plan, follows the filter and exports with the saved options", async () => {
    vi.useFakeTimers();
    const calls: [string, Record<string, unknown> | undefined][] = [];
    setInvoker(async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "publish_plan") {
        const o = (args as { options: PublishOptions }).options;
        if (o.filter === "((") throw new Error("unexpected (");
        return { notes: o.selection === "all" ? ["A.md", "B.md", "C.md"] : ["A.md"], leftOut: o.selection === "all" ? 0 : 2 };
      }
      if (cmd === "publish_site") return { notes: 1, attachments: 2, files: 9, bytes: 100, privateLinks: 1, unresolvedLinks: 0, queryBlocks: 0, queryErrors: 0, searchCut: 0, outDir: "/srv/site" };
      return null;
    });
    const h = host();
    openPublishDialog(h);
    await flush();
    const preview = dialog().querySelector(".publish-preview")!;
    expect(preview.textContent).toBe("1 note will be published, 2 left out.");
    expect((dialog().querySelector("input[type=text][id$=title]") as HTMLInputElement).value).toBe("Mon site");
    expect(dialog().querySelectorAll("datalist option")).toHaveLength(2);
    expect(go().disabled).toBe(false);

    const all = dialog().querySelector<HTMLInputElement>("input[value=all]")!;
    all.checked = true;
    all.dispatchEvent(new Event("change"));
    await flush();
    expect(preview.textContent).toBe("3 notes will be published, 0 left out.");

    const filter = dialog().querySelector<HTMLInputElement>("input[id$=filter]")!;
    filter.value = "((";
    filter.dispatchEvent(new Event("input"));
    await flush();
    expect(preview.textContent).toContain("unexpected (");
    expect(preview.classList.contains("error")).toBe(true);
    expect(go().disabled).toBe(true);
    filter.value = "";
    filter.dispatchEvent(new Event("input"));
    await flush();
    expect(go().disabled).toBe(false);

    dialog().dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    const site = calls.find(([c]) => c === "publish_site")!;
    expect(site[1]).toMatchObject({ outDir: "/srv/site", options: { selection: "all", title: "Mon site" } });
    expect(typeof site[1]!.utcOffsetMin).toBe("number");
    expect(h.saved[0]?.publishDir).toBe("/srv/site");
    expect(h.saved[0]?.publish).toMatchObject({ selection: "all" });
    expect(dialog().querySelector(".publish-result")!.textContent).toBe("Published 1 note and 2 attachments. 1 link to an unpublished note is shown as plain text.");
    const open = [...dialog().querySelectorAll("button")].find((b) => b.textContent === "Open the site")!;
    expect(open.hidden).toBe(false);
    open.click();
    await flush();
    expect(calls.some(([c, a]) => c === "publish_open" && a?.outDir === "/srv/site")).toBe(true);
  });

  it("needs a folder and published notes before it can run", async () => {
    vi.useFakeTimers();
    setInvoker(async (cmd) => (cmd === "publish_plan" ? { notes: [], leftOut: 4 } : null));
    openPublishDialog(host({ vaultSettings: () => ({ publish: {} }) as unknown as VaultSettings }));
    await flush();
    expect(dialog().querySelector(".publish-preview")!.textContent).toContain("No note has publish: true yet");
    expect(go().disabled).toBe(true);
    [...dialog().querySelectorAll("button")].find((b) => b.textContent === "Choose…")!.click();
    await flush();
    const dirInput = dialog().querySelector<HTMLInputElement>("input[id$=dir]")!;
    expect(dirInput.value).toBe("/home/me/www");
    expect(go().disabled).toBe(true);
    dirInput.value = "";
    dirInput.dispatchEvent(new Event("input"));
    expect(go().disabled).toBe(true);
  });

  it("describes a report in a sentence or two", () => {
    expect(reportText({ notes: 3, attachments: 0, files: 5, bytes: 1, privateLinks: 0, unresolvedLinks: 2, queryBlocks: 1, queryErrors: 1, searchCut: 1200, outDir: "/x" })).toBe(
      "Published 3 notes and 0 attachments. 2 links point to notes that do not exist. 1 query block has an error. The site is large: past the start of 1,200 notes, the search finds words by their beginning.",
    );
  });
});
