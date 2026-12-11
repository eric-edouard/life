/** Each line of a byte stream as it arrives, split on "\n"; an unended last line is given only with `tail`. */
export async function* linesFrom(
  body: AsyncIterable<Uint8Array>,
  { tail = true }: { tail?: boolean } = {}
) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of body) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    yield* lines;
  }
  if (tail && rest) {
    yield rest;
  }
}
