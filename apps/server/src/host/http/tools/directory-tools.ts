import {
  changeDirectoryEntry,
  DirectoryEntryChange,
  directoryReceiptOf,
  directoryRefOf,
  UNCHANGED,
} from "../../acts/change-directory-entry";
import { sharedWrite } from "./shared-write";

// His directory, by his words: always on (it needs no source), his token only like `save_owner_words_to_memory`.
export const CHANGE_DIRECTORY_ENTRY = sharedWrite({
  access: "reversible",
  allowedAgentRoles: ["main", "worker"],
  input: DirectoryEntryChange,
  isHisOnly: true,
  name: "change_directory_entry",
  run: async ({ said, ...change }, caller) => {
    // His words verbatim, never his last message in their place: they are kept beside the change.
    const a = { ...change, said: caller.hisWords(said, "quote") };
    const done = await changeDirectoryEntry(a);
    if (done.startsWith(UNCHANGED)) {
      return done;
    }
    const ref = directoryRefOf(a);
    caller.acted({
      kind: "done",
      what: directoryReceiptOf(a),
      ...(ref === undefined ? {} : { ref }),
    });
    return done;
  },
  says: [
    "Change {{owner}}'s directory, the facts only {{owner}} sets (`truth/`: people, organizations, projects, areas, goals, what Life may keep, who {{owner}} is), on {{owner}}'s word: one entry `add` or `edit`, a goal or project `remove`d, goals `reorder`ed; refused, changing nothing, if it would turn inconsistent. A remembered fact that is wrong: `correct_memory`.",
    [
      "Change {{owner}}'s directory (truth/: {{owner}}'s people, organizations, projects, areas and goals, and what Life may keep), one change: `kind` person, organization, project, area, goal, may_keep or me; `action` add or edit (a goal also `remove` and `reorder`). A person: `name`, `relation`, `aliases`, `handles` (added to the ones there; a phone or email also goes into the Mac's Contacts), `languages` (the languages they read, BCP 47 codes in order, replacing the list there: on {{owner}}'s own entry `me`, what is never translated for {{owner}}),",
      "`pictureFrom` (whose picture shows: `contacts`, a source's name, or `none`). An organization: the same but `languages`, and `domains` and `projects` (added), `people` (each `{id, role,",
      "until?}`: {{owner}}'s word on that one, replacing their role; `until` a year or a day once they left). A project: `name`, `area` (an id), `status`, `repos` and `people` (added); pure context, it starts no agent; `remove` with its `id` while nothing in {{owner}}'s directory names it and no open matter is filed under it. An area: `name`. A goal: `text` with the project ids it serves in backticks, added last in {{owner}}'s order, or `number` to replace one (naming no project keeps the ones it had; `projects`, bare ids, replaces them, `[]` drops them);",
      "`remove` with `number` (only once {{owner}} said yes to removing it); `reorder` with `order`, every goal's number once in {{owner}}'s new order. `goalsShown`: the words of goal `number` as {{owner}} saw them (for `reorder`, every goal's), so a goal that moved or changed since is refused. may_keep: `text`, what Life may and may not keep, replacing it. me (`edit`): `text`, who {{owner}} is (me.md's first paragraph), or `called`, what Life calls {{owner}}; one per change. `id` names the entry (a new one: from `name`). An edit replaces that whole entry (comments inside it are",
      "dropped; the data repo's git has the old one). It never deletes an entry but a goal or a project, nor changes more than that one entry or {{owner}}'s goals' list; checked on a copy first, it is refused, changing nothing, when {{owner}}'s directory would not stay consistent. Returns what changed.",
    ].join(" "),
  ],
});
