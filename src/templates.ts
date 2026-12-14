import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

/** Where templates named in a request are kept. */
export interface TemplateStore {
  /** The bytes of the template with this name, or undefined when there is no such template. Throws when the store cannot be read. */
  read(name: string): Buffer | undefined;
}

/** A name is a bare file name; realpath containment in `read` is what keeps a symlink from leading out. A link may land in a subdirectory, as in a Kubernetes ConfigMap volume. */
const isBareName = (name: string): boolean => name !== "" && name !== "." && name !== ".." && !/[/\\\0]/.test(name);

/** Failures a client can cause with a name, or a broken link in the directory, as opposed to a fault in the store. */
const ABSENT_CODES = ["ENOENT", "ENOTDIR", "ENAMETOOLONG", "ELOOP"];

const isAbsent = (error: unknown): boolean => ABSENT_CODES.includes((error as NodeJS.ErrnoException).code ?? "");

/** A template that is there but could not be read. This is a fault of the service, not of the request. */
export class TemplateReadError extends Error {
  constructor(name: string, cause: unknown) {
    super(`Template [${name}] could not be read: ${(cause as NodeJS.ErrnoException).code ?? "unknown error"}`, { cause });
    this.name = "TemplateReadError";
  }
}

/**
 * Serves the regular files directly inside `directory`. A name that is not a bare file name, or that resolves (through a
 * symlink, say) to anything outside the directory, is treated as not found, and so is a file that is not there. Any other
 * failure, such as a permission error, is thrown as a TemplateReadError. The directory is read on every call, so a change to it takes effect at
 * once. Throws a TemplateReadError for a file that is there but cannot be read. Throws when the directory does not exist, is not a directory, or cannot be read.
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
        return readFileSync(file);
      } catch (error) {
        if (isAbsent(error)) {
          return undefined;
        }
        throw new TemplateReadError(name, error);
      }
    }
  };
};
