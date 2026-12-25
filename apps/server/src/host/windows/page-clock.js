/** The setup and overview pages' one clock, in ms: every elapsed time and wait on them reads it (the browser can't import
 * `core/clock`). Served at the root beside them, where `../page-clock.js` lands from either. */
export default function pageNow() {
  return Date.now();
}
