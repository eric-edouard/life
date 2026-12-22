/** Check the native module without creating an identity or contacting a relay. */
export async function hasPhoneLink(): Promise<boolean> {
  try {
    const { Endpoint, SecretKey } = await import("@number0/iroh");
    return (
      typeof Endpoint === "function" &&
      typeof SecretKey?.fromBytes === "function"
    );
  } catch {
    // Builds without the Windows addon can still use a configured HTTPS connector.
    return false;
  }
}
