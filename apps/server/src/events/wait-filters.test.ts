import { describe, expect, test } from "bun:test";

import type { EventChannel } from "./event-channels";
import { filterRefusalOf } from "./wait-filters";

const makeChannel = (
  overrides: Partial<EventChannel> & Pick<EventChannel, "name">
): EventChannel => ({
  about: "",
  beat: 60_000,
  block: () => null,
  event: "payment.booked",
  hasPeople: false,
  hasPoint: false,
  isBusy: false,
  quantities: [],
  read: () => Promise.resolve([]),
  ...overrides,
});

const channels: EventChannel[] = [
  makeChannel({ name: "payments", quantities: ["eur_out", "eur_in"] }),
  makeChannel({ event: "stay.arrived", hasPoint: true, name: "places" }),
  makeChannel({
    event: "conversation.recorded",
    hasPeople: true,
    isBusy: true,
    name: "voice",
  }),
];

const lists = {
  known: ["payments", "places", "voice", "whatsapp"],
  on: ["payments", "places", "voice", "whatsapp"],
};

describe("filterRefusalOf (#792)", () => {
  test("refuses a filter when no single named channel supports both quantity and place together", () => {
    const refusal = filterRefusalOf(
      {
        channels: ["payments", "places"],
        latitude: 48.8566,
        longitude: 2.3522,
        quantity: "eur_out",
      },
      lists,
      channels
    );
    expect(refusal).toContain("no single channel named holds all of");
    expect(refusal).toContain("a place");
    expect(refusal).toContain("eur_out");
  });

  test("refuses a filter when no single named channel supports both quantity and person together", () => {
    const refusal = filterRefusalOf(
      {
        channels: ["payments", "voice"],
        person: "person:test-someone",
        quantity: "eur_out",
      },
      lists,
      channels
    );
    expect(refusal).toContain("no single channel named holds all of");
    expect(refusal).toContain("eur_out");
    expect(refusal).toContain("`person`");
  });

  test("accepts when a single named channel holds all specified keys together", () => {
    const hybrid = makeChannel({
      hasPeople: true,
      hasPoint: true,
      name: "hybrid",
      quantities: ["eur_out"],
    });
    expect(
      filterRefusalOf(
        {
          channels: ["payments", "hybrid"],
          latitude: 48.8566,
          longitude: 2.3522,
          person: "person:test-someone",
          quantity: "eur_out",
        },
        {
          known: [...lists.known, "hybrid"],
          on: [...lists.on, "hybrid"],
        },
        [...channels, hybrid]
      )
    ).toBeNull();
  });

  test("preserves single-key refusal messages when only place or quantity is unsupported", () => {
    expect(
      filterRefusalOf(
        { channels: ["payments"], latitude: 48.8566, longitude: 2.3522 },
        lists,
        channels
      )
    ).toContain("no channel named holds a place");
    expect(
      filterRefusalOf(
        { channels: ["places"], quantity: "eur_out" },
        lists,
        channels
      )
    ).toBe("no channel named holds eur_out");
  });
});
