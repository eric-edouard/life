import { describe, expect, it } from "bun:test";

import { edSignatureOf, isSignedBy } from "./check-mac-update";

/** A made-up Sparkle key pair: the raw public half in base64, as SUPublicEDKey holds it, and a signer. */
async function keyPair() {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  return {
    publicKey: Buffer.from(raw).toString("base64"),
    sign: async (data: Uint8Array) =>
      Buffer.from(
        await crypto.subtle.sign(
          "Ed25519",
          pair.privateKey,
          new Uint8Array(data)
        )
      ).toString("base64"),
  };
}

const zip = Buffer.from("a made-up zip");

describe("check-mac-update", () => {
  it("finds the signature of the named zip alone", () => {
    const appcast = `<item><enclosure url="https://example.test/v1.0.0/Life-1.0.0.zip" sparkle:edSignature="old" length="1"/></item>
<item><enclosure url="https://example.test/v1.1.0/Life-1.1.0.zip" sparkle:edSignature="new" length="13"/></item>`;
    expect(edSignatureOf(appcast, "Life-1.1.0.zip")).toBe("new");
    expect(() => edSignatureOf(appcast, "Life-2.0.0.zip")).toThrow();
  });

  it("accepts the zip signed by the previous app's key and refuses any other", async () => {
    const previous = await keyPair();
    const signature = await previous.sign(zip);
    expect(await isSignedBy(zip, signature, previous.publicKey)).toBe(true);
    expect(
      await isSignedBy(
        Buffer.from("another zip"),
        signature,
        previous.publicKey
      )
    ).toBe(false);
    const other = await keyPair();
    expect(await isSignedBy(zip, signature, other.publicKey)).toBe(false);
  });
});
