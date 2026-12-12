import {
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "../../acts/change-directory-entry";
import { sharedWrite } from "./shared-write";

// His directory, by his words: always on (it needs no source), his token only like `save_owner_words_to_memory`.
export const CHANGE_DIRECTORY_ENTRY = sharedWrite({
  access: "reversible",
  allowedAgentRoles: ["main"],
  input: DirectoryEntryChange,
  isHisOnly: true,
  name: "change_directory_entry",
  run: async ({ said, ...change }, caller) => {
    const done = await changeDirectoryEntry({
      ...change,
      said: caller.hisWords(said),
    });
    caller.acted({ kind: "done" });
    return done;
  },
  says: [
    "Change his directory (truth/: people, organizations, projects, areas, goals, what Life may keep, who he is): one entry, `add` or `edit`, or a goal `remove`d or `reorder`ed; refused, changing nothing, when his directory would not stay consistent.",
    [
      "Change his directory (truth/: his people, organizations, projects, areas and goals, and what Life may keep), one change: `kind` person, organization, project, area, goal, may_keep or me; `action` add or edit (a goal also `remove` and `reorder`). A person: `name`, `relation`, `aliases`, `handles` (added to the ones there), `languages` (the languages they read, BCP 47 codes in order, replacing the list there: on his own entry `me`, what is never translated for him),",
      "`pictureFrom` (whose picture shows: `contacts`, a source's name, or `none`). An organization: the same but `languages`, and `domains` and `projects` (added), `people` (each `{id, role,",
      "until?}`: his word on that one, replacing their role; `until` a year or a day once they left). A project: `name`, `area` (an id), `status`, `repos` and `people` (added); pure context, it starts no agent. An area: `name`. A goal: `text` with the project ids it serves in backticks, added last in his order, or `number` to replace one;",
      "`remove` with `number` (only once he said yes to removing it); `reorder` with `order`, every goal's number once in his new order. may_keep: `text`, what Life may and may not keep, replacing it. me (`edit`): `text`, who he is (me.md's first paragraph), or `called`, what Life calls him; one per change. `id` names the entry (a new one: from `name`). An edit replaces that whole entry (comments inside it are",
      "dropped; the data repo's git has the old one). It never deletes an entry but a goal, nor changes more than that one entry or his goals' list; checked on a copy first, it is refused, changing nothing, when his directory would not stay consistent. Returns what changed.",
    ].join(" "),
  ],
});
