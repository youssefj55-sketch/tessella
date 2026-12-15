import { afterEach, describe, expect, it } from "vitest";
import { setInvoker } from "../src/api";
import { setLanguage } from "../src/i18n";
import { closeModal } from "../src/ui/modal";
import { formatSize, openUnusedAttachments } from "../src/ui/unused";

const tick = () => new Promise((r) => setTimeout(r, 0));
const button = (text: RegExp) => [...document.querySelectorAll("button")].find((b) => text.test(b.textContent ?? "")) as HTMLButtonElement;

afterEach(() => {
  closeModal();
  document.body.innerHTML = "";
  setLanguage("en");
});

describe("unused attachments (P29)", () => {
  it("formats sizes in the user's language", () => {
    expect(formatSize(820, "en")).toBe("820 B");
    expect(formatSize(1_450_000, "fr")).toBe("1,5 Mo");
    expect(formatSize(250_000, "en")).toBe("250 KB");
  });

  it("moves only the ticked files to the trash, after asking", async () => {
    setLanguage("en");
    const deleted: string[] = [];
    let files = [
      { path: "old/a.png", kind: "image", size: 2000, mtime: 0 },
      { path: "b.pdf", kind: "pdf", size: 3000, mtime: 0 },
    ];
    setInvoker(async (cmd, args = {}) => {
      if (cmd === "unused_attachments") return files;
      if (cmd === "delete") {
        deleted.push(args.path as string);
        files = files.filter((f) => f.path !== args.path);
      }
      return null;
    });
    const trashed: string[][] = [];
    await openUnusedAttachments({ open: async () => undefined, trashed: async (p) => void trashed.push(p) });
    expect(button(/Move 2 file\(s\) to the trash \(5 KB\)/)).toBeTruthy();
    const boxes = [...document.querySelectorAll<HTMLInputElement>(".unused-list input[type=checkbox]")];
    boxes[1]!.click();
    button(/Move 1 file\(s\)/).click();
    await tick();
    button(/^Move to the trash$/).click();
    await tick();
    await tick();
    expect(deleted).toEqual(["old/a.png"]);
    expect(trashed).toEqual([["old/a.png"]]);
    expect([...document.querySelectorAll(".unused-list li")].map((li) => li.textContent)).toEqual(["b.pdfb.pdf 3 KB"]);
  });

  it("says so when nothing is unused", async () => {
    setInvoker(async () => []);
    await openUnusedAttachments({ open: async () => undefined, trashed: async () => undefined });
    expect(document.querySelector(".unused-attachments")!.textContent).toContain("Every attachment is used");
  });
});
