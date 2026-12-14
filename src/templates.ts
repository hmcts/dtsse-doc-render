import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

/** Where templates named in a request are kept. */
export interface TemplateStore {
  /** The bytes of the template with this name, or undefined when there is no such template. Throws when the store cannot be read. */
  read(name: string): Buffer | undefined;
}

/** A name is a bare file name; realpath containment in `read` is what keeps a symlink from leading out. */
const isBareName = (name: string): boolean => name !== "" && name !== "." && name !== ".." && !/[/\\\0]/.test(name);

const isAbsent = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/**
 * Serves the regular files directly inside `directory`. A name that is not a bare file name, or that resolves (through a
 * symlink, say) to anything outside the directory, is treated as not found, and so is a file that is not there. Any other
 * failure, such as a permission error, is thrown. The directory is read on every call, so a change to it takes effect at
 * once. Throws when the directory does not exist, is not a directory, or cannot be read.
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
        if (path.dirname(file) !== root || !statSync(file).isFile()) {
          return undefined;
        }
        return readFileSync(file);
      } catch (error) {
        if (isAbsent(error)) {
          return undefined;
        }
        const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
        throw new Error(`Template [${name}] could not be read: ${code}`, { cause: error });
      }
    }
  };
};
