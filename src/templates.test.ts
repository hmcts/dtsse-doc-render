import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { directoryTemplateStore } from "./templates.ts";

let root: string;
let dir: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "templates-"));
  dir = path.join(root, "templates");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "Claim.docx"), "claim");
  writeFileSync(path.join(root, "Secret.docx"), "secret");
  mkdirSync(path.join(dir, "nested"));
  writeFileSync(path.join(dir, "nested", "Inner.docx"), "inner");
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

  it("throws, naming the template and the code, for a failure other than a missing file", () => {
    symlinkSync("Spin.docx", path.join(dir, "Spin.docx"));
    expect(() => directoryTemplateStore(dir).read("Spin.docx")).toThrow("Template [Spin.docx] could not be read: ELOOP");
  });

  it.skipIf(process.getuid?.() === 0)("throws for a file it cannot read", () => {
    const locked = path.join(dir, "Locked.docx");
    writeFileSync(locked, "x", { mode: 0o000 });
    expect(() => directoryTemplateStore(dir).read("Locked.docx")).toThrow("Template [Locked.docx] could not be read: EACCES");
  });

  it("reads a file directly inside the directory", () => {
    expect(directoryTemplateStore(dir).read("Claim.docx")?.toString()).toBe("claim");
  });

  it("reads the directory on every call, so a change takes effect at once", () => {
    const store = directoryTemplateStore(dir);
    expect(store.read("New.docx")).toBeUndefined();
    writeFileSync(path.join(dir, "New.docx"), "new");
    expect(store.read("New.docx")?.toString()).toBe("new");
    writeFileSync(path.join(dir, "New.docx"), "newer");
    expect(store.read("New.docx")?.toString()).toBe("newer");
  });

  it("follows a symlink that stays inside the directory", () => {
    expect(directoryTemplateStore(dir).read("Alias.docx")?.toString()).toBe("claim");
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
