import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import type { Descriptor } from "../../sources/shared/contract";
import { appHere, enabledSources, readySources } from "./sources";

/** Something people ask Life for that no account or app here can answer yet, and the page of his Life app that connects it. */
export interface NotConnected {
  connectAt: string;
  what: "calendar" | "mail" | "messages";
}

const settingsPage = (place: string) => `life://open?screen=settings/${place}`;

/**
 * What an agent would otherwise learn as "nothing found": a source that broke says so in Life's health, one he never
 * connected said nothing, so his agent told him to do it himself.
 */
export function notConnected(
  config: Pick<Settings, "appointmentsCalendar" | "sources"> = settings(),
  readyOf: (sources: Descriptor[]) => Descriptor[] = readySources
): NotConnected[] {
  const ready = readyOf(
    enabledSources(undefined, config.sources).filter(
      (s) => (s.messaging !== undefined || s.kind === "mail") && appHere(s)
    )
  );
  return [
    ...(ready.some((s) => s.messaging !== undefined)
      ? []
      : [
          {
            connectAt: settingsPage("phone/messaging-networks"),
            what: "messages" as const,
          },
        ]),
    ...(ready.some((s) => s.kind === "mail")
      ? []
      : [{ connectAt: settingsPage("computer/setup"), what: "mail" as const }]),
    ...(config.appointmentsCalendar === undefined
      ? [
          {
            connectAt: settingsPage("appointmentsCalendar"),
            what: "calendar" as const,
          },
        ]
      : []),
  ];
}
