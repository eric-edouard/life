import { settings } from "../../core/settings";
import { readScreenWordsDaySummary } from "../../memory/search/search";

/**
 * What Life read on his screen today, for his own Settings alone: Life's window here (`life computer-screen today`,
 * the overview's count) and his phone (`read_screen_words_today`, his token only). Titles and times, never the words;
 * no model sees it.
 */
export const readScreenWordsToday = () =>
  readScreenWordsDaySummary(settings().screen?.excludedApps ?? []);
