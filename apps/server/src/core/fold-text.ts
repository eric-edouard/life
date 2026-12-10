const MARKS = /\p{M}/gu;

/** `s` with every combining mark removed after canonical decomposition: "Élodie" -> "Elodie", "père" -> "pere". */
export const withoutMarks = (s: string) =>
  s.normalize("NFD").replace(MARKS, "");
