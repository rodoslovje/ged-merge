import { describe, expect, it } from "vitest";
import { findInDirectory } from "./mediaLookup";

type Tree = { [name: string]: Tree | string };

/** A minimal in-memory FileSystemDirectoryHandle over a nested object. */
function fakeDir(tree: Tree): FileSystemDirectoryHandle {
  const fileHandle = (name: string, content: string) => ({
    kind: "file",
    name,
    getFile: async () => new File([content], name),
  });
  return {
    kind: "directory",
    async getDirectoryHandle(name: string) {
      const child = tree[name];
      if (typeof child !== "object") throw new DOMException("missing", "NotFoundError");
      return fakeDir(child);
    },
    async getFileHandle(name: string) {
      const child = tree[name];
      if (typeof child !== "string") throw new DOMException("missing", "NotFoundError");
      return fileHandle(name, child);
    },
    async *[Symbol.asyncIterator]() {
      for (const [name, child] of Object.entries(tree)) {
        yield [name, typeof child === "string" ? fileHandle(name, child) : fakeDir(child)];
      }
    },
  } as unknown as FileSystemDirectoryHandle;
}

const folder = fakeDir({
  "03_fotografije": { "034_nagrobniki": { "lesnik.jpg": "grave" } },
  "04_primarni_viri": {
    "041_cerkveni_arhivi": {
      zupnija_crnomelj: { "01_rojstne": { "krst.jpg": "deep" } },
      zupnija_ajdovec: { "01_rojstne": { "krst.jpg": "other parish" } },
    },
  },
  "root.jpg": "root",
});

const text = async (file: File | null) => (file ? await file.text() : null);

describe("findInDirectory", () => {
  it("resolves an absolute path from another machine by its suffix, at any depth", async () => {
    const stored =
      "D:\\SynologyDrive\\1PROJEKTI\\RODOSLOVJE\\04_primarni_viri\\041_cerkveni_arhivi\\zupnija_crnomelj\\01_rojstne\\krst.jpg";
    expect(await text(await findInDirectory(folder, stored))).toBe("deep");
  });

  it("prefers the stored subfolder over another file of the same name", async () => {
    const stored = "C:/x/04_primarni_viri/041_cerkveni_arhivi/zupnija_ajdovec/01_rojstne/krst.jpg";
    expect(await text(await findInDirectory(folder, stored))).toBe("other parish");
  });

  it("resolves a relative path and a file in the folder root", async () => {
    expect(await text(await findInDirectory(folder, "03_fotografije/034_nagrobniki/lesnik.jpg"))).toBe("grave");
    expect(await text(await findInDirectory(folder, "E:\\old\\root.jpg"))).toBe("root");
  });

  it("falls back to the filename within two levels of subfolders", async () => {
    expect(await text(await findInDirectory(folder, "E:\\elsewhere\\LESNIK.JPG"))).toBe("grave");
    expect(await findInDirectory(folder, "E:\\elsewhere\\missing.jpg")).toBeNull();
  });
});
