/** The digits of a handle; validation and any leading plus belong to its caller. */
export const digitsOf = (text: string) => text.replaceAll(/\D/g, "");
