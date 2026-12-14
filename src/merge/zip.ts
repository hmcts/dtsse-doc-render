import { unzipSync } from "fflate";
import { LimitError } from "./errors.ts";
import type { Limits } from "./limits.ts";

export class DocxFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocxFormatError";
  }
}

/** Entries and uncompressed bytes counted so far across every archive of one merge, the template and its includes. */
export interface ArchiveTally {
  entries: number;
  total: number;
}

const newTally = (): ArchiveTally => ({ entries: 0, total: 0 });

const mib = (n: number): string => `${Math.round(n / (1024 * 1024))} MiB`;

/**
 * The names and declared uncompressed sizes in an archive's central directory, or undefined when it can't be read, in
 * which case fflate reports the archive as unreadable. ZIP64 sizes are left to fflate.
 */
const declaredSizes = (zip: Uint8Array): { count: number; entries: { name: () => string; size: number }[] } | undefined => {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) {
    if (zip.length - end > 65557) {
      return undefined;
    }
    end--;
  }
  if (end < 0) {
    return undefined;
  }
  const count = view.getUint16(end + 10, true);
  const entries: { name: () => string; size: number }[] = [];
  let at = view.getUint32(end + 16, true);
  for (let i = count; i > 0; i--) {
    if (at + 46 > zip.length || view.getUint32(at, true) !== 0x02014b50) {
      return undefined;
    }
    const start = at + 46;
    const nameLength = view.getUint16(at + 28, true);
    const size = view.getUint32(at + 24, true);
    if (size !== 0xffffffff) {
      entries.push({ name: () => decoder.decode(zip.subarray(start, start + nameLength)), size });
    }
    at = start + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return { count, entries };
};

const decoder = new TextDecoder();

/** The limit an archive's declared sizes break, if any; used once fflate has refused it, to say why. */
const declaredLimit = (zip: Uint8Array, limits: Limits, tally: ArchiveTally): LimitError | undefined => {
  const declared = declaredSizes(zip);
  if (!declared) {
    return undefined;
  }
  if (tally.entries + declared.count > limits.maxEntries) {
    return new LimitError(`the archive has more than ${limits.maxEntries} entries`, "entries");
  }
  let total = tally.total;
  for (const { name, size } of declared.entries) {
    if (size > limits.maxEntryBytes) {
      return new LimitError(`${name()} is larger than ${mib(limits.maxEntryBytes)} uncompressed`, "entryBytes");
    }
    total += size;
    if (total > limits.maxTotalBytes) {
      return new LimitError(`the archive is larger than ${mib(limits.maxTotalBytes)} uncompressed`, "totalBytes");
    }
  }
  return undefined;
};

/**
 * Inflates every entry, refusing an archive whose declared sizes break the limits. fflate inflates into a buffer of the
 * declared size and fails if the data is longer, so the declared sizes bound the real ones; an entry declaring no size
 * but carrying data would be inflated without a bound, so it is refused. The limits apply to the tally, so an include
 * counts against the same budget as the template that calls it.
 */
export function unzipWithin(archive: Buffer, limits: Limits, tally: ArchiveTally = newTally()): Record<string, Uint8Array> {
  const zip = new Uint8Array(archive.buffer, archive.byteOffset, archive.byteLength);
  const before = { ...tally };
  try {
    return unzipSync(zip, {
      filter: (file) => {
        if (++tally.entries > limits.maxEntries) {
          throw new LimitError(`the archive has more than ${limits.maxEntries} entries`, "entries");
        }
        if (file.originalSize > limits.maxEntryBytes) {
          throw new LimitError(`${file.name} is larger than ${mib(limits.maxEntryBytes)} uncompressed`, "entryBytes");
        }
        tally.total += file.originalSize;
        if (tally.total > limits.maxTotalBytes) {
          throw new LimitError(`the archive is larger than ${mib(limits.maxTotalBytes)} uncompressed`, "totalBytes");
        }
        if (file.originalSize === 0 && file.compression !== 0 && file.size > 16) {
          throw new DocxFormatError(`${file.name} declares no uncompressed size but has data`);
        }
        return true;
      }
    });
  } catch (e) {
    if (e instanceof LimitError || e instanceof DocxFormatError) {
      throw e;
    }
    // fflate refuses a declared size beyond deflate's ratio before the filter sees it, as unreadable data.
    throw declaredLimit(zip, limits, before) ?? new DocxFormatError(`not a readable zip archive: ${e instanceof Error ? e.message : String(e)}`);
  }
}
