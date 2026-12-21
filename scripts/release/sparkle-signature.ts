// The public half of Sparkle's key pair, which every app carries as SUPublicEDKey: a new pair changes it here.
export const sparklePublicKey = "J3CtCGPj/CZ3Uk/nJ19xnb8ApFSYzm8rdOIlzyhNohk=";

/** Whether `signature` (base64) signs `data` under the raw Ed25519 `publicKey` (base64), as Sparkle checks it. */
const bytesForCrypto = (data: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(data);

export async function isSignedBy(
  data: Uint8Array,
  signature: string,
  publicKey: string
) {
  const key = await crypto.subtle.importKey(
    "raw",
    bytesForCrypto(Buffer.from(publicKey, "base64")),
    "Ed25519",
    false,
    ["verify"]
  );
  return await crypto.subtle.verify(
    "Ed25519",
    key,
    bytesForCrypto(Buffer.from(signature, "base64")),
    bytesForCrypto(data)
  );
}
