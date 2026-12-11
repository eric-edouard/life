import "./only-in-tests";
import { preparePassages } from "../memory/units/passage-writer";

export const writePassages = (
  ...args: Parameters<typeof preparePassages>
): void => {
  preparePassages(...args)();
};
