import type { SourceFile } from "../../records/source";
import type { FileBytesReader } from "../../sources/shared/contract";

// The sources' on-demand readers of a file's bytes (`Descriptor.readFileBytes`): what tells a file Life can read from
// one it never can, for the readers that show a file and the describer that reads it.

let fileByteReaders: readonly FileBytesReader[] = [];

/** Registers source-provided file byte readers (`Descriptor.readFileBytes`), called once by `memory/units/sources.ts`. */
export const registerFileByteReaders = (
  readers: readonly FileBytesReader[]
): void => {
  fileByteReaders = readers;
};

/** The registered readers, in order. */
export const fileByteReadersNow = (): readonly FileBytesReader[] =>
  fileByteReaders;

/** Whether a source's on-demand reader gets a file's bytes (a Gmail file): the network, not this Mac. */
export const isReadOnDemand = (f: SourceFile): boolean =>
  fileByteReaders.some((r) => r.canRead?.(f) === true);

/** Whether Life can get a file's bytes: on this Mac, or via a source's on-demand `readFileBytes`. */
export const isOnHand = (f: SourceFile): boolean =>
  Boolean(f.path) || isReadOnDemand(f);
