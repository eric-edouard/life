// Pure deterministic hashing shared by records/ and other layers without pulling core-io.

/** The first `n` hex of a hash of `s`: how ids and content hashes are made. */
export const digest = (
  algo: Bun.SupportedCryptoAlgorithms,
  s: string | Uint8Array,
  n: number
) => new Bun.CryptoHasher(algo).update(s).digest("hex").slice(0, n);
