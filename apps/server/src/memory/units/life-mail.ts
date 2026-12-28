import { settings } from "../../core/settings";

/** Life's own mail: the sender it had before it mailed from his own Google account (none set, none is known by its sender), and how `compose` (report.ts) starts every subject. */
export const LIFE_MAIL = {
  get from() {
    return settings().pastReportSender;
  },
  subject: "Life · ",
};
