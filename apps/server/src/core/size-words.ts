/** A size in words, as his phone writes one: "12 kB", "100 MB", "2.1 GB". */
export const sizeWords = (n: number) =>
  n < 1e6
    ? `${Math.ceil(n / 1e3)} kB`
    : n < 1e9
      ? `${Number((n / 1e6).toFixed(1))} MB`
      : `${Number((n / 1e9).toFixed(1))} GB`;
