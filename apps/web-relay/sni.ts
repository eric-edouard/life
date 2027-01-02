// The name a visitor's TLS asks for (SNI), read from its first record, the ClientHello, without ending TLS: the relay
// routes on it and passes every byte on unopened.

/** The most the relay waits for before giving up on a ClientHello: one TLS record. */
export const MAX_HELLO = 5 + 16_384;

/** How many bytes the first record needs in all, once its 5-byte header is in; null before that. */
export function helloLengthOf(bytes: Uint8Array): number | null {
  return bytes.length < 5 ? null : 5 + (bytes[3] ?? 0) * 256 + (bytes[4] ?? 0);
}

/**
 * The server name in a whole ClientHello record, lowercased, or null when the record is no ClientHello or names none.
 * Every length is checked against what is there: garbage reads as null, never throws.
 */
export function sniOf(bytes: Uint8Array): string | null {
  const end = helloLengthOf(bytes);
  // A handshake record (22) holding a ClientHello (1).
  if (end === null || bytes.length < end || bytes[0] !== 22 || bytes[5] !== 1) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, end);
  // Record header 5, handshake header 4, version 2, random 32.
  let at = 5 + 4 + 2 + 32;
  const u8 = () => (at < end ? view.getUint8(at) : -1);
  const u16 = () => (at + 1 < end ? view.getUint16(at) : -1);
  const skip = (n: number) => {
    at += n;
    return n >= 0 && at <= end;
  };
  if (!(skip(1 + u8()) && skip(2 + u16()) && skip(1 + u8()))) {
    return null;
  }
  const extensionsEnd = at + 2 + u16();
  at += 2;
  while (at + 4 <= Math.min(extensionsEnd, end)) {
    const type = u16();
    at += 2;
    const length = u16();
    at += 2;
    if (type === 0) {
      // server_name: list length 2, then entries of type 1, length 2, name.
      at += 2;
      if (u8() !== 0) {
        return null;
      }
      at += 1;
      const nameLength = u16();
      at += 2;
      if (nameLength <= 0 || at + nameLength > end) {
        return null;
      }
      return new TextDecoder()
        .decode(bytes.subarray(at, at + nameLength))
        .toLowerCase();
    }
    if (!skip(length)) {
      return null;
    }
  }
  return null;
}

/** A PROXY v1 line's most bytes, its `\r\n` included (the spec's bound). */
export const MAX_PROXY_LINE = 107;
const LEADING_ZEROS = /^0+(?=.)/;
const PROXY_START = Buffer.from("PROXY ");
const PROXY_LINE = /^PROXY (?:(?:TCP4|TCP6) (\S+) \S+ \d+ \d+|UNKNOWN[^\r]*)$/;

/**
 * The visitor's address from the PROXY v1 line Fly's proxy writes before a visitor's bytes (`fly.toml`'s
 * `proxy_proto`): its source keyed as limits count it (an IPv6 address by its /64, which one subscriber holds) and the
 * line's length; "short" while the line is still arriving; null when the bytes are no PROXY line.
 */
export function proxySourceOf(
  bytes: Uint8Array
): { length: number; source: string } | "short" | null {
  const head = Buffer.from(bytes.subarray(0, MAX_PROXY_LINE));
  if (!PROXY_START.subarray(0, head.length).equals(head.subarray(0, 6))) {
    return null;
  }
  const end = head.indexOf("\r\n");
  if (end === -1) {
    return bytes.length < MAX_PROXY_LINE ? "short" : null;
  }
  const line = PROXY_LINE.exec(
    new TextDecoder().decode(bytes.subarray(0, end))
  );
  return line
    ? { length: end + 2, source: sourceKeyOf(line[1] ?? "unknown") }
    : null;
}

/** An IPv4 address as is; an IPv6 one as its /64 (`2001:db8:0:1::/64`). */
function sourceKeyOf(address: string) {
  if (!address.includes(":") || address.includes(".")) {
    return address.slice(address.lastIndexOf(":") + 1);
  }
  const [head = "", tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const groups = [
    ...left,
    ...Array.from({ length: 8 - left.length - right.length }, () => "0"),
    ...right,
  ];
  return `${groups
    .slice(0, 4)
    .map((g) => g.toLowerCase().replace(LEADING_ZEROS, ""))
    .join(":")}::/64`;
}
