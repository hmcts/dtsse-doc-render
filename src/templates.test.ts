import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { directoryTemplateStore, TemplateReadError } from "./templates.ts";

/** A file the store accepts as a .docx: the zip signature, then a label the tests read back. */
const docx = (label: string): Buffer => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(label)]);

let root: string;
let dir: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "templates-"));
  dir = path.join(root, "templates");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "Claim.docx"), docx("claim"));
  writeFileSync(path.join(root, "Secret.docx"), docx("secret"));
  mkdirSync(path.join(dir, "nested"));
  writeFileSync(path.join(dir, "nested", "Inner.docx"), docx("inner"));
  symlinkSync(path.join(root, "Secret.docx"), path.join(dir, "Escape.docx"));
  symlinkSync(path.join(root, "templates"), path.join(dir, "Loop"));
  symlinkSync(path.join(dir, "Claim.docx"), path.join(dir, "Alias.docx"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("directoryTemplateStore", () => {
  it.each(["absent", "Secret.docx"])("refuses to start on %s", (name) => {
    expect(() => directoryTemplateStore(path.join(root, name))).toThrow();
  });

  it.skipIf(process.getuid?.() === 0)("refuses to start on a directory it cannot read", () => {
    const closed = path.join(root, "closed");
    mkdirSync(closed);
    chmodSync(closed, 0o000);
    try {
      expect(() => directoryTemplateStore(closed)).toThrow();
    } finally {
      chmodSync(closed, 0o700);
    }
  });

  it("finds nothing for a link that loops back on itself", () => {
    symlinkSync("Spin.docx", path.join(dir, "Spin.docx"));
    expect(directoryTemplateStore(dir).read("Spin.docx")).toBeUndefined();
  });

  it("finds nothing for a name too long for the file system", () => {
    expect(directoryTemplateStore(dir).read(`${"a".repeat(300)}.docx`)).toBeUndefined();
  });

  it("serves a Kubernetes ConfigMap volume: name -> ..data/name -> ..<timestamp>/name", () => {
    const volume = path.join(root, "volume");
    const stamp = path.join(volume, "..2026_12_14_10_00_00.1");
    mkdirSync(stamp, { recursive: true });
    writeFileSync(path.join(stamp, "Mapped.docx"), docx("mapped"));
    symlinkSync("..2026_12_14_10_00_00.1", path.join(volume, "..data"));
    symlinkSync("..data/Mapped.docx", path.join(volume, "Mapped.docx"));
    const store = directoryTemplateStore(volume);
    expect(store.read("Mapped.docx")?.subarray(4).toString()).toBe("mapped");
    expect(store.read("..data")).toBeUndefined();
  });

  it("serves a bare name that is a link into a subdirectory", () => {
    symlinkSync("nested/Inner.docx", path.join(dir, "ViaNested.docx"));
    expect(directoryTemplateStore(dir).read("ViaNested.docx")?.subarray(4).toString()).toBe("inner");
  });

  it("finds nothing for a link to the directory itself", () => {
    symlinkSync(".", path.join(dir, "Self"));
    expect(directoryTemplateStore(dir).read("Self")).toBeUndefined();
  });

  it.skipIf(process.getuid?.() === 0)("throws for a file it cannot read", () => {
    const locked = path.join(dir, "Locked.docx");
    writeFileSync(locked, "x", { mode: 0o000 });
    expect(() => directoryTemplateStore(dir).read("Locked.docx")).toThrow(
      expect.objectContaining({ name: "TemplateReadError", message: "Template [Locked.docx] could not be read: EACCES" })
    );
  });

  it("reads a file directly inside the directory", () => {
    expect(directoryTemplateStore(dir).read("Claim.docx")?.subarray(4).toString()).toBe("claim");
  });

  it("reads the directory on every call, so a change takes effect at once", () => {
    const store = directoryTemplateStore(dir);
    expect(store.read("New.docx")).toBeUndefined();
    writeFileSync(path.join(dir, "New.docx"), docx("new"));
    expect(store.read("New.docx")?.subarray(4).toString()).toBe("new");
    writeFileSync(path.join(dir, "New.docx"), docx("newer"));
    expect(store.read("New.docx")?.subarray(4).toString()).toBe("newer");
  });

  it("follows a symlink that stays inside the directory", () => {
    expect(directoryTemplateStore(dir).read("Alias.docx")?.subarray(4).toString()).toBe("claim");
  });

  it("finds nothing for a missing name", () => {
    expect(directoryTemplateStore(dir).read("Missing.docx")).toBeUndefined();
  });

  it("finds nothing when the directory has been removed since startup", () => {
    const store = directoryTemplateStore(dir);
    rmSync(dir, { recursive: true });
    expect(store.read("Claim.docx")).toBeUndefined();
  });

  it.each([
    "",
    ".",
    "..",
    "../Secret.docx",
    "..\\Secret.docx",
    "nested/Inner.docx",
    "./Claim.docx",
    "Claim.docx/",
    "nested",
    "Loop",
    "Loop/Claim.docx",
    "Claim.docx\0",
    "%2e%2e/Secret.docx"
  ])("finds nothing for %j", (name) => {
    expect(directoryTemplateStore(dir).read(name)).toBeUndefined();
  });

  it("finds nothing for an absolute path", () => {
    expect(directoryTemplateStore(dir).read(path.join(dir, "Claim.docx"))).toBeUndefined();
    expect(directoryTemplateStore(dir).read(path.join(root, "Secret.docx"))).toBeUndefined();
  });

  it("finds nothing for a symlink that leaves the directory", () => {
    expect(directoryTemplateStore(dir).read("Escape.docx")).toBeUndefined();
  });

  it("finds nothing for a directory", () => {
    expect(directoryTemplateStore(dir).read("nested")).toBeUndefined();
  });
});

describe("directoryTemplateStore names and contents", () => {
  it("finds only .docx names, so other files kept in the directory can't be named", () => {
    writeFileSync(path.join(dir, "client-secret"), docx("secret"));
    writeFileSync(path.join(dir, "notes.txt"), docx("notes"));
    const store = directoryTemplateStore(dir);
    expect(store.read("client-secret")).toBeUndefined();
    expect(store.read("notes.txt")).toBeUndefined();
    expect(store.read("CLAIM.DOCX")).toBeUndefined();
  });

  it("raises a stored file that is not a zip as a TemplateReadError", () => {
    writeFileSync(path.join(dir, "Legacy.docx"), "not a zip");
    expect(() => directoryTemplateStore(dir).read("Legacy.docx")).toThrow(TemplateReadError);
    expect(() => directoryTemplateStore(dir).read("Legacy.docx")).toThrow("Template [Legacy.docx] could not be read: not a .docx");
  });
});
