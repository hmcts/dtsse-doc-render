import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

/** Where templates named in a request are kept. */
export interface TemplateStore {
  /** The bytes of the template with this name, or undefined when there is no such template. */
  read(name: string): Buffer | undefined;
}

/** A name is a bare file name: nothing that could lead out of the directory, whatever the platform. */
const isBareName = (name: string): boolean =>
  name !== "" && name !== "." && name !== ".." && !/[/\\\0]/.test(name) && path.basename(name) === name && !path.isAbsolute(name);

/**
 * Serves the regular files directly inside `directory`. A name that is not a bare file name, or that resolves (through a
 * symlink, say) to anything outside the directory, is treated as not found. The directory is read on every call, so a
 * change to it takes effect at once.
 */
export const directoryTemplateStore = (directory: string): TemplateStore => ({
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
    } catch {
      return undefined;
    }
  }
});
