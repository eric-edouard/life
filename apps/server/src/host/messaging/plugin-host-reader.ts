import { sliceWellFormedOf } from "../../core/clip-words";
import { clock, HOUR } from "../../core/clock";
import { isSourceHidden } from "../../memory/corrections/hidden-sources";
import { readObservationsForDays } from "../../memory/index/memory-reads";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { peopleReadsOf } from "../../memory/people/people-reads";
import {
  nameable,
  readPeople,
  readPlacesVisited,
} from "../../memory/people/read-people";
import { readObservation } from "../../memory/reads/changes";
import { day as readDay } from "../../memory/reads/memory-holdings";
import { dayNow } from "../../memory/time/zone-store";
import type {
  PluginCardSubmission,
  PluginCardSubmitter,
  PluginHostReadContext,
  PluginHostReader,
  PluginMemoryScope,
} from "../../plugins/contract";
import { submitPluginAction } from "../../plugins/plugin-actions";
import { createPluginMessagingReader } from "./plugin-messaging-read";

const DAY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PLUGIN_CARD_DEADLINE_MS = 24 * HOUR;

const clampLimit = (value: unknown, fallback: number, max: number): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(1, Math.floor(value)), max)
    : fallback;

function clipOneLine(text: string, max: number): string {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${sliceWellFormedOf(flat, max - 1)}…`;
}

/** Builds the fixed-invariant `Ask` payload for a proactive plugin approval card (`host.submitCard`). */
export function pluginProactiveCardAskOf(
  card: PluginCardSubmission,
  now: Date
) {
  const title = clipOneLine(card.title, 80);
  const rawQuestion = clipOneLine(card.title, 119);
  const question = rawQuestion.endsWith("?") ? rawQuestion : `${rawQuestion}?`;
  const rawContext =
    card.body ?? `Plugin "${card.pluginId}" requested action "${card.action}".`;
  const context =
    rawContext.length <= 1200
      ? rawContext
      : `${sliceWellFormedOf(rawContext, 1199)}…`;
  return {
    ask: title,
    context,
    deadline: new Date(now.getTime() + PLUGIN_CARD_DEADLINE_MS).toISOString(),
    onSilence: null,
    options: [
      { id: "allow", label: card.approveLabel ?? "Allow" },
      {
        icon: "drop" as const,
        id: "dismiss",
        label: card.dismissLabel ?? "Dismiss",
      },
    ],
    push: "good_moment" as const,
    question,
    recommended: "allow",
    title,
  };
}

export const pluginCardSubmitter: PluginCardSubmitter = {
  async submit(card: PluginCardSubmission): Promise<{ id: string }> {
    const now = clock();
    const submitted = await submitPluginAction(
      {
        actionName: card.action,
        installId: card.installId,
        payload: card.params,
        pluginId: card.pluginId,
        requestedAt: now.toISOString(),
      },
      (requestId) =>
        submitOwnerRequest(
          `plugin:${card.pluginId}`,
          pluginProactiveCardAskOf(card, now),
          now,
          undefined,
          { requestId }
        )
    );
    return { id: submitted.id };
  },
};

const pluginMessagingReader = createPluginMessagingReader();

export const pluginHostReader: PluginHostReader = {
  async read(
    scope: PluginMemoryScope,
    query: Record<string, unknown>,
    ctx?: PluginHostReadContext
  ): Promise<unknown> {
    switch (scope) {
      case "chat": {
        return await pluginMessagingReader.readChat(query, ctx);
      }
      case "day": {
        const date =
          typeof query.date === "string" && DAY_DATE_RE.test(query.date)
            ? query.date
            : dayNow();
        return await readDay(date, {
          view: query.view === "full" ? "full" : "summary",
        });
      }
      case "matters": {
        const limit = clampLimit(query.limit, 20, 50);
        return readOpenMatters()
          .slice(0, limit)
          .map((m) => ({
            goal: m.goal,
            id: m.id,
            lastEventAt: m.lastEventAt,
            lifecycle: m.lifecycle,
            ...(m.nextStep === undefined ? {} : { nextStep: m.nextStep.kind }),
            ...(m.openedAt === undefined ? {} : { openedAt: m.openedAt }),
            ...(m.title === undefined ? {} : { title: m.title }),
          }));
      }
      case "messages": {
        return await pluginMessagingReader.readMessages(query, ctx);
      }
      case "observations": {
        if (typeof query.id === "string") {
          return await readObservation(query.id);
        }
        const date =
          typeof query.date === "string" && DAY_DATE_RE.test(query.date)
            ? query.date
            : dayNow();
        const limit = clampLimit(query.limit, 20, 50);
        const people = await readPeople();
        const { observations } = await readObservationsForDays(
          peopleReadsOf(people),
          { dates: [date] }
        );
        return observations
          .filter((o) => !isSourceHidden(o.source.channel))
          .slice(0, limit)
          .map((o) => ({
            date: o.date,
            id: o.id,
            text: o.text,
            type: o.type,
            ...(o.when === null ? {} : { when: o.when }),
          }));
      }
      case "people": {
        const limit = clampLimit(query.limit, 50, 200);
        const filter =
          typeof query.name === "string" && query.name.trim().length > 0
            ? query.name.trim().toLowerCase()
            : null;
        const people = await readPeople();
        return nameable(people)
          .filter(
            (p) => filter === null || p.name.toLowerCase().includes(filter)
          )
          .slice(0, limit)
          .map((p) => {
            const relation = people.relationOf(`person:${p.id}`);
            return {
              id: p.id,
              name: p.name,
              ...(relation === null ? {} : { relation }),
            };
          });
      }
      case "places": {
        const q: Parameters<typeof readPlacesVisited>[0] = {
          ...(typeof query.at === "string" ? { at: query.at } : {}),
          ...(typeof query.from === "string" ? { from: query.from } : {}),
          ...(typeof query.latitude === "number"
            ? { latitude: query.latitude }
            : {}),
          ...(typeof query.longitude === "number"
            ? { longitude: query.longitude }
            : {}),
          ...(typeof query.place === "string" ? { place: query.place } : {}),
          ...(typeof query.radiusM === "number"
            ? { radiusM: query.radiusM }
            : {}),
          ...(typeof query.to === "string" ? { to: query.to } : {}),
        };
        const hasFilter =
          q.at !== undefined ||
          q.place !== undefined ||
          (q.latitude !== undefined && q.longitude !== undefined);
        return (
          (await readPlacesVisited(hasFilter ? q : { ...q, at: dayNow() })) ??
          ""
        );
      }
      default: {
        return null;
      }
    }
  },
};
