import { settings } from "../../core/settings";

/** Life's own mail: its sender (the `mail` setting; none set, no mail is Life's), and how `compose` (report.ts) starts every subject. */
export const LIFE_MAIL = {
  get from() {
    return settings().mail?.from;
  },
  subject: "Life · ",
};
