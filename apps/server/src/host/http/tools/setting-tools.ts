import { z } from "zod";

import { notDone } from "../../../core/refused";
import { settings, withSettingsSnapshot } from "../../../core/settings";
import { readAgentScopeNames } from "../../../memory/identity/read-truth";
import { readModelPrivacy } from "../../../models/ai-privacy";
import {
  SettingChange,
  settingDefinitionOf,
} from "../../../wire/settings/setting-definitions";
import { isOwnersApp } from "../../connector/tool-call";
import { estimateHistoryForDate } from "../../integrations/backfill-estimate";
import { chatFiltersOf } from "../../messaging/chat-filter-change";
import { readChatMarks } from "../../messaging/chat-marks";
import {
  hasAnyHidden,
  hiddenSubjectsOf,
  readHiddenInLifeSummary,
} from "../../messaging/hidden-in-life";
import { readOwnSounds } from "../../messaging/own-sounds";
import { readListedRequests } from "../../open-requests/open-requests";
import { readYesterdayNotifications } from "../../owner-requests/yesterday-notifications";
import { withKeptSounds } from "../../settings/kept-sounds";
import {
  changeSettingOf,
  reportingPeriodsOf,
  reportingUnanswered,
} from "../../settings/settings-gate";
import { openMacSetupStep } from "../../setup/mac-steps";
import { readSettingsView, SettingsQuery } from "../../setup/settings-view";
import { readSetupSteps } from "../../status/setup-steps";
import { connectorTool } from "../mcp-tool";
import { sharedWrite, writeAuthorizationOf } from "./shared-write";

// His settings (`wire/settings/setting-definitions.ts`): read whole or by section (`read_settings`, the connector's and the main
// session's), and changed through the gate's one writer (`change_setting`: his token, his tap on the screen included,
// the main session, or a registered worker quoting the words he gave its assignment). A paired agent app is refused: nothing
// here can check the words it claims.

export const READ_SETTINGS = connectorTool({
  access: "read",
  input: SettingsQuery,
  name: "read_settings",
  run: async (q, caller) => {
    const settingsView = await withSettingsSnapshot(async (current) => ({
      ...(await readSettingsView(q)),
      ...(q.key === undefined && q.section === undefined && isOwnersApp(caller)
        ? {
            reportingUnanswered: reportingUnanswered(current),
            ...reportingPeriodsOf(current.reporting),
          }
        : {}),
    }));
    const view =
      settingsView.aiOverview &&
      caller.can.isHisRead &&
      caller.isBudgeted === false &&
      isOwnersApp(caller)
        ? {
            ...settingsView,
            aiOverview: {
              ...settingsView.aiOverview,
              privacy: readModelPrivacy(),
            },
          }
        : settingsView;
    // Compact summary of Life-only chat notification overrides, mutes, draft levels, and filters (`chat-marks.json`).
    let cachedMarks: ReturnType<typeof readChatMarks> | undefined;
    const marksNow = () => {
      cachedMarks ??= readChatMarks();
      return cachedMarks;
    };
    const wantsChatNotifications =
      q.key === undefined &&
      (q.section === "messaging" ||
        q.section === "notifications" ||
        (q.section === undefined && caller.isBudgeted !== true));
    const chatNotificationsField = wantsChatNotifications
      ? (() => {
          const marks = marksNow();
          return {
            chatNotifications: {
              chatOverrides: Object.values(marks.chats).filter(
                (m) => m.notify !== undefined
              ).length,
              filters: chatFiltersOf(marks),
              mutedChats: Object.values(marks.chats).filter(
                (m) => m.mutedUntil !== undefined
              ).length,
              personOverrides: Object.values(marks.people).filter(
                (m) => m.notify !== undefined
              ).length,
              sourceDraftNotify: Object.fromEntries(
                Object.entries(marks.sources).flatMap(([k, v]) =>
                  v === undefined ? [] : [[k, v.notify] as const]
                )
              ),
            },
          };
        })()
      : {};
    // Its cards' titles are for his own screen alone.
    if (q.section === "notifications" && isOwnersApp(caller)) {
      return {
        ...view,
        ...chatNotificationsField,
        yesterday: await readYesterdayNotifications(),
      };
    }
    // The names AI by project picks from, for his own screen alone; every other reader has his areas and projects already.
    const scopes = settings().agentService?.scopes ?? {};
    const names =
      isOwnersApp(caller) &&
      q.key === undefined &&
      (q.section ?? "agents") === "agents"
        ? readAgentScopeNames(Object.keys(scopes))
        : undefined;
    const agentScopes = names === undefined ? {} : { agentScopes: names };
    // Reversible Hide in Life list for Settings → Privacy → Hidden: his own UI apps only, never budgeted agent reads.
    const wantsHidden =
      caller.can.isHisRead &&
      caller.isBudgeted !== true &&
      q.key === undefined &&
      (q.section === undefined ||
        q.section === "sources" ||
        q.section === "profile");
    const hiddenInLife = wantsHidden
      ? await (async () => {
          const marks = marksNow();
          if (!hasAnyHidden(hiddenSubjectsOf(marks))) {
            return { affectedMatters: [], chats: [], matters: [], people: [] };
          }
          const open = await readListedRequests().catch(() => []);
          return await readHiddenInLifeSummary(open);
        })()
      : undefined;
    const hiddenField = hiddenInLife === undefined ? {} : { hiddenInLife };
    // Who has a sound of their own, for Settings > Sounds: his own apps only, like the hidden list.
    const wantsSounds =
      caller.can.isHisRead &&
      caller.isBudgeted !== true &&
      q.key === undefined &&
      q.section === undefined;
    if (caller.isBudgeted !== true || q.key !== undefined) {
      return q.key === undefined && q.section === undefined
        ? {
            ...view,
            ...agentScopes,
            ...chatNotificationsField,
            ...hiddenField,
            ...(wantsSounds
              ? {
                  ownSounds: await readOwnSounds(
                    undefined,
                    undefined,
                    marksNow()
                  ),
                }
              : {}),
            setupSteps: await readSetupSteps(),
          }
        : {
            ...view,
            ...agentScopes,
            ...chatNotificationsField,
            ...hiddenField,
          };
    }
    // The full catalog is for the phone picker. A budgeted reader can request the model key.
    const { aiOverview, profile, openRouterModels: _models, ...rest } = view;
    // Each account's plan usage stays on the section reads, so the whole read fits.
    const { accounts, ...overview } = aiOverview ?? {};
    return {
      ...rest,
      ...chatNotificationsField,
      ...(aiOverview !== undefined && {
        aiOverview: q.section === undefined ? overview : aiOverview,
      }),
      ...(q.section === "profile" && profile ? { profile } : {}),
      // Omit `control` alongside `info` on budgeted reads without `key` so the whole reads index fits 30 KB.
      settings: view.settings.map(
        ({ control: _control, info: _info, ...s }) => {
          // The whole reads index fits 30 KB. Destination detail stays on the section and key reads.
          if (
            q.section === undefined &&
            (s.key === "todoList" || s.key === "appointmentsCalendar")
          ) {
            const { caption: omitted, ...row } = s;
            return row;
          }
          if (
            q.section === undefined &&
            /^liveVoice\.\w+\.language$/u.test(s.key)
          ) {
            const { choices: omitted, ...row } = s;
            return row;
          }
          return s;
        }
      ),
    };
  },
  says: [
    "{{owner}}'s settings as they stand, by section (JSON): each one's key, words, value, default and rules.",
    [
      "{{owner}}'s settings as they stand now (JSON): `sections`, in the screen's order (`id`, `title`); `settings`, each with `key`, `label`, `caption`, `section`, `choices` (each `{label, value}`), `control` (how {{owner}}'s screen draws it: `kind` pills, switch, stepper or number with `min` and `max`, text, date, list, multi with `options`, or page with an `editor` tree (object fields, map, list, union or scalar choices); omitted on the reads surface unless `key` is given),",
      "`unit` (a number's word, `word`, shown before it when `isBefore`), `default`, `value`, `isChanged` (it differs from its default), `isUnavailable` (the voice server did not answer; do not draw Off or Reset),",
      '`rules` (`typed`: never on spoken words; `confirm`: only after {{owner}}\'s "Are you sure?"; `disable`: confirmed when turning off; `leaves`: typed, and confirmed when it widens what leaves the Mac; `developer`) and `info` (`title`, `what`, `effect`, `default`, `note`: what to tell {{owner}} about it; omitted on the reads surface unless `key` is given).',
      "A `key` read of `todoList` or `appointmentsCalendar` checks that destination now. `destinationAccess.state` distinguishes off, unsupported, unknown, no_list, readable, calendar_editor, calendar_read_only and access failures. `google_sign_in` and `google_scope` concern this row's `value.account`. A Mac permission the computer can open has `destinationAccess.openStep`. No check writes anything. `reminderZone` on `todoList` is the time zone its timed alarms ring in.",
      "`macStep` (`{id, status}`): the Mac step that sets it up. Also `macSteps` (each `{id, section, label, caption, status, canOpen}`, status `done`, `needed`, `waiting`, `broken` or `unknown` (the check could not answer: not done, nor missing); opened on {{owner}}'s Mac by `open_mac_setup_step`; completed setup-page steps stay reopenable when `canOpen`) with `macStepWords`, the words their rows share, `aiOverview` (with AI or Agents: timestamped summary of Memory, Ask Life's effective account, configured inheritance and any pending/failed switch, Agents, and backup, with no emails; `accounts`, on the reads surface only when `section` is given, is T3's plan usage of each signed-in account: `instanceId`, `label`, `checkedAt`, `windows` (`usedPercent`, absent when unknown; `resetsAt`), `savedResets`, `needsUsageAccess`; `memory.usage` is the memory's own login's, never one of them),",
      "`myConversationsNeeds` (with the pendant: what {{owner}}'s computer lacks for `voice.keptVoices` `my_conversations`, `nothing`, `local_speech` or `owner_voice`), `profile` (with Profile: `{called, about, mayKeep, goals: [{number, text, projects}], languages}` from `truth/`; on the reads surface only when `section` is `profile`), and `pairedApps` (each `{client, name, agent, isPhone, isMacApp?}`; `revoke_paired_app`), `automation` (with Agents: how much Life does unasked, `level` `wait`, `ask`, `small` or `custom`, and `levels`, each with the settings it sets in `parts`; `needsTodoApp`: auto-add counts for none), `chatNotifications` (with Messaging or Notifications: Life-only `sourceDraftNotify` per network, override/mute counts, and `filters`; inspect chats with `read_chat_list` and amend with `change_local_chat_state`), and `yesterday` ({{owner}}'s phone or Mac app, with `section` `notifications`: `day` and each notification's `at`, `title`, `result`, the instructions that decided and `atLevels`, its result at each interruption level, `isAbout` when not sure). The whole read, off the reads surface, also has `setupSteps`: what setting Life up still lacks, in order (each `{id, label, gain, by, state, isSkippable}`; `state` `needed`, `waiting` (open at the computer), `working`, `done` with `isTested`, `broken`, `skipped` with the `undo` change that asks for it again, or `unknown`; `reason`, and `macStep` for `open_mac_setup_step`); one {{owner}} doesn't need is added to the setting `setupSkipped`. `section` or `key` narrows it. One changes through `change_setting`.",
    ].join(" "),
  ],
  surfaces: ["connector", "reads"],
  versioned: true,
});

/**
 * His settings changed through the gate (`changeSetting`): his tap in his app (no `said`; `confirmed` after its "Are you
 * sure?") or his verbatim words (`said`), from his own token, the main session, or a registered worker on the words he gave
 * its assignment. A change of his phone's own (`phone.*`) is a `setting` act too: his phone reads them again and carries it out.
 */
export const CHANGE_SETTING = sharedWrite({
  access: "reversible",
  agentTool: {
    fields: { said: z.string().min(1).max(2000) },
    omit: ["confirmed", "acceptsRetention", "initialReporting"],
  },
  allowedAgentRoles: ["main", "worker"],
  input: z.object({
    acceptsRetention: z.string().min(1).optional(),
    initialReporting: z.literal(true).optional(),
    changes: z
      .array(SettingChange)
      .max(20)
      .default([])
      .describe("Each `{key, value}`; `value` null puts its default back"),
    confirmed: z
      .boolean()
      .optional()
      .describe(
        "Verified phone or Mac app only: {{owner}}'s tap on \"Are you sure?\" in {{owner}}'s app"
      ),
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "{{owner}}'s words of this ask, verbatim; required except for a verified phone or Mac app tap"
      ),
  }),
  isHisOnly: true,
  name: "change_setting",
  run: async (
    { changes, confirmed, said, acceptsRetention, initialReporting },
    caller
  ) => {
    if (
      acceptsRetention !== undefined &&
      (!isOwnersApp(caller) || said !== undefined)
    )
      throw notDone("Choose this model in Settings.");
    const authorization = writeAuthorizationOf(caller, said, confirmed);
    if (initialReporting && authorization.confirmed?.by !== "tap")
      throw notDone("Confirm reporting choices in Life.");
    if (changes.length === 0 && acceptsRetention === undefined) {
      throw notDone("name a setting in `changes`.");
    }
    const hasPluginChange = changes.some((c) => c.key.startsWith("plugin."));
    const isFromConnectedAssistant =
      hasPluginChange &&
      ((caller.askedVia.via === "connector" && !isOwnersApp(caller)) ||
        (caller.askedVia.via === "session" &&
          caller.can.word === "his" &&
          caller.isAssistantWords?.(authorization.words) === true));
    const isPairedOwnerTap =
      isOwnersApp(caller) && authorization.from === "tap";
    const kept = await changeSettingOf(
      await withKeptSounds(changes, {
        canReadFiles: caller.askedVia.via === "session",
      }),
      authorization.words,
      authorization.from,
      initialReporting
        ? { by: "tap", initialReporting }
        : authorization.confirmed,
      undefined,
      acceptsRetention,
      authorization.isPhoneTap,
      isFromConnectedAssistant,
      isPairedOwnerTap
    );
    // A setting set to the value it had changed nothing: no receipt for it.
    const moved = kept.filter((s) => s.changed);
    if (moved.length > 0) {
      caller.acted({
        kind: "done",
        what: `Changed ${moved.map((s) => settingDefinitionOf(s.key)?.label ?? s.key).join(", ")}`,
      });
    }
    if (moved.some((s) => s.key.startsWith("phone."))) {
      caller.acted({ kind: "setting" });
    }
    return kept.map(({ changed: _, ...now }) => now);
  },
  says: [
    "Change {{owner}}'s settings on {{owner}}'s word or tap: `changes`, each `{key, value}` of a setting `read_settings` lists (`null`: its default). A key not listed or a value that does not fit is refused, changing nothing; some need {{owner}}'s confirming tap. {{owner}}'s mode and push loudness are instructions, not settings.",
    () =>
      [
        "Change {{owner}}'s settings: `changes`, each `{key, value}` of a setting `read_settings` lists, `value` as its `value` reads there (`null` puts its default back; say the new value and its default). A key not listed or a value that does not fit is refused, changing nothing. `typed` settings never change on spoken words; `confirm` ones (and a `leaves` one widening what leaves the Mac or a path Life runs) only after {{owner}}'s \"Are you sure?\": {{owner}}'s tap in {{owner}}'s app (`confirmed`) or `--yes` in the terminal.",
        "{{owner}}'s phone's own settings (`phone.*`) change the same way; {{owner}}'s phone carries one out when the answer reaches it. {{owner}}'s mode (`prepare`, `tell`, `out`) or how loud every push is (`quiet`, `interrupt`) is `apply_owner_instruction` with `scope: \"all\"`, never this.",
        "`automationLevel`, alone in `changes`, sets how much Life does unasked: `wait`, `ask` or `small`, writing only what differs of its four settings (`read_settings`' `automation`) under their own rules; its row's `undo` is for {{owner}}'s app's Undo.",
        "The send guard, a send only as the exact draft {{owner}} tapped, what leaves the Mac and {{owner}}'s keys are never settings. Returns each setting changed as it now stands, with its default.",
      ].join(" "),
  ],
});

export const ESTIMATE_HISTORY = connectorTool({
  access: "read",
  input: z
    .object({
      from: z.iso
        .date()
        .describe("Start date (YYYY-MM-DD) to estimate older history from"),
    })
    .strict(),
  name: "estimate_history",
  run: ({ from }) => estimateHistoryForDate(from),
  says: "Estimates time and AI cost for reading older history starting at `from` (YYYY-MM-DD), matching setup's calculation.",
  surfaces: ["connector"],
});

export const SETTING_TOOLS = [READ_SETTINGS, ESTIMATE_HISTORY];

// A Mac step opened on his Mac (`openMacSetupStep`), his token only: Mac setup is one of his settings. It never takes a key or a
// sign-in: those are Mac steps, taken on the Mac.
/** His ask to open a Mac step on his Mac: changes nothing itself. */
export const OPEN_MAC_SETUP_STEP = sharedWrite({
  access: "reversible",
  agentTool: { fields: { said: z.string().min(1).max(2000) } },
  allowedAgentRoles: ["main", "worker"],
  input: z.object({
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "{{owner}}'s words of this ask, verbatim; required except for a verified phone or Mac app tap"
      ),
    step: z
      .string()
      .min(1)
      .max(100)
      .describe("A Mac step's `id`, as `read_settings`' `macSteps` give it"),
  }),
  isHisOnly: true,
  name: "open_mac_setup_step",
  run: async ({ said, step }, caller) => {
    writeAuthorizationOf(caller, said);
    const opened = await openMacSetupStep(step);
    caller.acted({ kind: "done", what: "Opened a setup step on your Mac" });
    return opened;
  },
  says: [
    "Open a setup/permission step (`macSteps` in `read_settings`) on {{owner}}'s Mac. Asked to see it (pairing QR too), show {{owner}} its picture without viewing it.",
    "Open one Mac step on {{owner}}'s Mac: `step`, a step's `id` as `read_settings`' `macSteps` give it (with its status: `done`, `needed`, `waiting`, `broken`, `unknown`). Its pane opens there (Life's setup window, or System Settings for a permission) with a notification, in case {{owner}}'s Mac is locked; the step then reads `waiting` until its status changes. It changes nothing itself: {{owner}} takes the key or sign-in on {{owner}}'s Mac. Never take a key, a password or a sign-in in words: say it is a Mac step and open it. What a step shows is {{owner}}'s to see from afar: asked for it (the QR code of `pair`, say), open the step, save a picture of that window to a file and show {{owner}} the file in this thread, without looking at the picture or reading its text yourself. A pairing code works once, for 5 minutes: never use it, type it or show it to anyone else. Returns `{id, status}`.",
  ],
});
