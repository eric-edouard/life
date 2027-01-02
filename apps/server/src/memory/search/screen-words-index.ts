// Thin coordinator re-exporting the screen-words search index: store/sync (`screen-words-store.ts`),
// FTS5 + CJK/Thai lexical lookup (`screen-words-lexical.ts`), and local semantic vectors (`screen-words-vectors.ts`).
export { searchScreenWordsIndex } from "./screen-words-lexical";
export {
  CJK_OR_THAI,
  isRowInScreenSpan,
  SCREEN_WORDS_SEARCH,
  screenDeletionSpansOf,
} from "./screen-words-store";
export {
  indexScreenWordRowsInBackground,
  searchScreenWordsSemantic,
} from "./screen-words-vectors";
