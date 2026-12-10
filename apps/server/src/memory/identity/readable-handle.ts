/** A network's own id (WhatsApp's `…@lid`, a bridge's `@…:server`), Life's own `inf_…` id or bare digits: no one reads it as who someone is. */
const NETWORK_ID = /@lid$|^@[^@\s]+:|^inf_|^\d+$/;

/** Whether he can read a name, handle or address as someone (a name, a phone, an email): never a network's own id. */
export const isReadableHandle = (handle: string) => !NETWORK_ID.test(handle);
