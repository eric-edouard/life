const REGRESSION =
  /^\/\/\/?\s*Regression case:?\s+(?:`(?<quoted>[^`]+)`|(?<plain>[^\s:]+))(?=[:\s]|$)/u;
const TEST = /^(?:@MainActor\s+)?@Test(?=\s|\(|$)/u;

/** Only a test's own comment can identify a moved regression. */
export const hasSwiftCaseMarker = (source: string, id: string): boolean => {
  let marked = false;
  const lines = source.split("\n");
  for (const line of lines) {
    const value = line.trim();
    if (marked && TEST.test(value)) {
      return true;
    }
    const match = REGRESSION.exec(value)?.groups;
    marked =
      (marked && (value.startsWith("//") || value === "@MainActor")) ||
      (match?.quoted ?? match?.plain) === id;
  }
  return false;
};
