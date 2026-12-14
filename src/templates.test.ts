import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

  it("finds nothing when the directory does not exist", () => {
    expect(directoryTemplateStore(path.join(root, "absent")).read("Claim.docx")).toBeUndefined();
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
