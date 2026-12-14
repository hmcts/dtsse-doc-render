import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

/** Where templates named in a request are kept. */
export interface TemplateStore {
  /** The bytes of the template with this name, or undefined when there is no such template. Throws when the store cannot be read. */
  read(name: string): Buffer | undefined;
}

/**
 * A name is a bare .docx file name, so a name taken from request data (refLookup:) can't open other files kept in the
 * directory, such as those of a mounted Secret. Realpath containment in `read` is what keeps a symlink from leading out;
 * a link may land in a subdirectory, as in a Kubernetes ConfigMap volume.
 */
const isBareName = (name: string): boolean => /\.docx$/i.test(name) && !/[/\\\0]/.test(name);

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/** Failures a client can cause with a name, or a broken link in the directory, as opposed to a fault in the store. */
const ABSENT_CODES = ["ENOENT", "ENOTDIR", "ENAMETOOLONG", "ELOOP"];

const isAbsent = (error: unknown): boolean => ABSENT_CODES.includes((error as NodeJS.ErrnoException).code ?? "");

/** A template that is there but could not be read. This is a fault of the service, not of the request. */
export class TemplateReadError extends Error {
  constructor(name: string, cause: unknown, reason = (cause as NodeJS.ErrnoException | undefined)?.code ?? "unknown error") {
    super(`Template [${name}] could not be read: ${reason}`, { cause });
    this.name = "TemplateReadError";
  }
}

/**
 * Serves the .docx files directly inside `directory`, read on every call so a change takes effect at once. A name that is
 * not a bare .docx file name, a link that resolves outside the directory, and a file that is not there are not found. A
 * file that is there but can't be read, or isn't a zip, is a TemplateReadError. Throws at once when the directory does not
 * exist, is not a directory, or cannot be read.
 */
export const directoryTemplateStore = (directory: string): TemplateStore => {
  const real = realpathSync(directory);
  if (!statSync(real).isDirectory()) {
    throw new Error(`${directory} is not a directory`);
  }
  accessSync(real, constants.R_OK | constants.X_OK);
  return {
    read(name) {
      if (!isBareName(name)) {
        return undefined;
      }
      try {
        const root = realpathSync(directory);
        const file = realpathSync(path.join(root, name));
        if (!file.startsWith(root + path.sep) || !statSync(file).isFile()) {
          return undefined;
        }
        const bytes = readFileSync(file);
        if (!bytes.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)) {
          throw new TemplateReadError(name, undefined, "not a .docx");
        }
        return bytes;
      } catch (error) {
        if (error instanceof TemplateReadError) {
          throw error;
        }
        if (isAbsent(error)) {
          return undefined;
        }
        throw new TemplateReadError(name, error);
      }
    }
  };
};
