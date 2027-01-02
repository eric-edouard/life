import "./only-in-tests";
import { storeAskFile } from "../host/owner-requests/ask-file-writes";

/** Made-up `bytes` kept as his phone's upload keeps them. */
export async function keepAskFile(bytes: string) {
  const kept = await storeAskFile(new Blob([bytes]).stream());
  if ("refused" in kept) {
    throw new Error(kept.refused);
  }
  return kept;
}
