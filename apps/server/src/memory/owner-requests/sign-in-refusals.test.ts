import { describe, expect, test } from "bun:test";

import type { SignInRefusal, SignInTask } from "./sign-in-refusals";
import {
  signInRefusalFor,
  signInRefusalsOf,
  signInSiteOf,
} from "./sign-in-refusals";

// His decline of a sign-in binds the task and the site, whatever the account, page, code or reset (the Vault plan).

type Card = Parameters<typeof signInRefusalsOf>[0][number];

const cardOf = (
  id: string,
  picked: string[] | undefined,
  over: { assignment?: string; matter?: string; url?: string } = {}
): Card => ({
  ...(picked
    ? {
        answer: {
          at: "2026-12-17T10:00:00.000Z",
          id,
          kind: "answered",
          options: picked,
          schemaVersion: 3,
          via: "connector",
        },
      }
    : {}),
  assignment: over.assignment ?? "asg_a",
  id,
  matter: over.matter,
  needs: [
    {
      account: "work",
      kind: "signin",
      url: over.url ?? "https://accounts.example.com/login",
    },
  ],
  options: [
    { id: "sign-in", label: "Sign in", signsIn: true },
    { id: "receipt", label: "Use receipt" },
    { icon: "drop", id: "drop", label: "Drop" },
  ],
});

describe("a sign-in's site", () => {
  test("a sign-in's site errs wide: a subdomain, another port or a country's second level all name the one site", () => {
    expect(
      [
        "https://accounts.example.com/login",
        "https://example.com:8443/reset",
        "https://www.example.com.",
        "https://login.example.co.uk/",
        "https://example.co.uk/",
        "https://shop.example.th/",
        "https://127.0.0.1:8443/",
        "https://localhost/",
        // An unlisted suffix widens to two labels; trailing dots never narrow it.
        "https://accounts.co.io/login",
        "https://example.com../login",
      ].map(signInSiteOf)
    ).toStrictEqual([
      "example.com",
      "example.com",
      "example.com",
      "example.co.uk",
      "example.co.uk",
      "example.th",
      "127.0.0.1",
      "localhost",
      "co.io",
      "example.com",
    ]);
  });
});

describe("what declines", () => {
  test("any answer but the sign-in option declines; his sign-in or no answer refuses nothing", () => {
    expect(
      signInRefusalsOf([
        cardOf("dec_000000000001", ["drop"], { matter: "mat_a" }),
        cardOf("dec_000000000002", ["receipt"]),
        cardOf("dec_000000000003", ["sign-in"]),
        cardOf("dec_000000000004", undefined),
      ]).map((r: SignInRefusal): string[] => [
        r.card,
        r.site,
        r.matter ?? "",
        r.assignment ?? "",
      ])
    ).toStrictEqual([
      ["dec_000000000001", "example.com", "mat_a", "asg_a"],
      ["dec_000000000002", "example.com", "", "asg_a"],
    ]);
  });
});

describe("what a decline refuses", () => {
  test("a decline refuses the same site on its matter for any assignment, and off a matter only its own assignment", () => {
    const refusals = signInRefusalsOf([
      cardOf("dec_000000000001", ["drop"], { matter: "mat_a" }),
      cardOf("dec_000000000002", ["receipt"], {
        assignment: "asg_off",
        url: "https://other.example.org/",
      }),
    ]);
    const refusedBy = (task: SignInTask, url: string): string =>
      signInRefusalFor(refusals, task, url)?.card ?? "";
    expect([
      // A replacement worker on the same matter, another account's page, the site's reset page.
      refusedBy(
        { assignment: "asg_b", matter: "mat_a" },
        "https://id.example.com/reset"
      ),
      refusedBy({ matter: "mat_a" }, "https://example.com:8443/code"),
      // Another site on the same matter, the same site on another matter.
      refusedBy({ matter: "mat_a" }, "https://bank.example.net/"),
      refusedBy(
        { assignment: "asg_c", matter: "mat_b" },
        "https://accounts.example.com/"
      ),
      // Off a matter: only the assignment that asked it.
      refusedBy({ assignment: "asg_off" }, "https://example.org/login"),
      refusedBy({ assignment: "asg_new" }, "https://example.org/login"),
      // The asking assignment on another matter, or off a matter, is another task.
      refusedBy(
        { assignment: "asg_a", matter: "mat_b" },
        "https://accounts.example.com/"
      ),
      refusedBy({ assignment: "asg_a" }, "https://accounts.example.com/"),
      refusedBy(
        { assignment: "asg_off", matter: "mat_b" },
        "https://example.org/login"
      ),
    ]).toStrictEqual([
      "dec_000000000001",
      "dec_000000000001",
      "",
      "",
      "dec_000000000002",
      "",
      "",
      "",
      "",
    ]);
  });
});
