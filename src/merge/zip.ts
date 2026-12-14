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
const declaredSizes = (zip: Uint8Array): { name: string; size: number }[] | undefined => {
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
  const entries: { name: string; size: number }[] = [];
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (at + 46 > zip.length || view.getUint32(at, true) !== 0x02014b50) {
      return undefined;
    }
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
    const size = view.getUint32(at + 24, true);
    if (size !== 0xffffffff) {
      entries.push({ name, size });
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
};

/**
 * Inflates every entry, refusing an archive whose declared sizes break the limits. fflate inflates into a buffer of the
 * declared size and fails if the data is longer, so the declared sizes bound the real ones; an entry declaring no size
 * but carrying data would be inflated without a bound, so it is refused. The limits apply to the tally, so an include
 * counts against the same budget as the template that calls it.
 */
export function unzipWithin(archive: Buffer, limits: Limits, tally: ArchiveTally = newTally()): Record<string, Uint8Array> {
  const zip = new Uint8Array(archive.buffer, archive.byteOffset, archive.byteLength);
  // fflate refuses a declared size beyond deflate's ratio before the filter sees it, as an unreadable archive, so the
  // declared sizes are checked against the limits first.
  let declaredTotal = tally.total;
  for (const { name, size } of declaredSizes(zip) ?? []) {
    if (size > limits.maxEntryBytes) {
      throw new LimitError(`${name} is larger than ${mib(limits.maxEntryBytes)} uncompressed`, "entryBytes");
    }
    declaredTotal += size;
    if (declaredTotal > limits.maxTotalBytes) {
      throw new LimitError(`the archive is larger than ${mib(limits.maxTotalBytes)} uncompressed`, "totalBytes");
    }
  }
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
    throw new DocxFormatError(`not a readable zip archive: ${e instanceof Error ? e.message : String(e)}`);
  }
}
