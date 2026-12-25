import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { McpServer } from "@modelcontextprotocol/server";

import { writeJson } from "../../../core/files";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { SECRET_DIRS } from "../../../core/secret";
import { SETTINGS } from "../../../core/settings";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import {
  appendPeerExchange,
  recordPairedPeer,
} from "../../connector/peer-store";
import type { Caller } from "../../connector/tool-call";
import type { LifeServer } from "../mcp-tool";
import { lifeServerOf } from "../mcp-tool";
import {
  MANAGE_CONNECTED_LIFE,
  READ_CONNECTED_LIVES,
} from "./peer-connector-tools";

const peerDir = () => SECRET_DIRS.peers;

const callerOf = (isHisPhone: boolean): Caller<LifeServer> => ({
  can: {
    actsOnHisTurnOnly: false,
    isHisRead: true,
    requiresSaid: false,
    word: "his",
    writesQuietLine: false,
  },
  isHisPhone,
  reader: { kind: "owner" },
  report: () => undefined,
  server: lifeServerOf(
    "connector",
    new McpServer({ name: "Life", version: "1.0.0" })
  ),
});

const phoneCaller = callerOf(true);
const nonPhoneCaller = callerOf(false);

describe("Connected Lives connector tools", () => {
  beforeEach(() => {
    setSystemTime(new Date("2026-12-25T10:00:00.000Z"));
    rmSync(peerDir(), { force: true, recursive: true });
  });

  afterEach(() => {
    setSystemTime();
    rmSync(peerDir(), { force: true, recursive: true });
  });

  test("read_connected_lives lists all peers and filters by peer or personRef", async () => {
    const leo = recordPairedPeer({
      endpointId: "a".repeat(64),
      name: "Leo",
      personRef: "people/leo.md",
      rule: "Share free/busy and shared plans.",
      trust: "direct",
    });
    const sam = recordPairedPeer({
      endpointId: "b".repeat(64),
      name: "Sam",
      personRef: "people/sam.md",
      trust: "ask_first",
    });
    appendPeerExchange({
      at: "2026-12-25T10:00:00.000Z",
      direction: "inbound",
      exchangeId: "pex_1",
      kind: "ask",
      peerId: leo.endpointId,
      peerName: "Leo",
      text: "Free for dinner?",
    });
    appendPeerExchange({
      at: "2026-12-25T10:01:00.000Z",
      direction: "inbound",
      exchangeId: "pex_2",
      kind: "ask",
      peerId: sam.endpointId,
      peerName: "Sam",
      text: "Deck ready?",
    });

    const all = await READ_CONNECTED_LIVES.run({}, phoneCaller);
    expectWire("read_connected_lives", JSON.stringify(all));
    expect(all).toMatchObject({
      exchanges: [{ exchangeId: "pex_1" }, { exchangeId: "pex_2" }],
      peers: [{ name: "Leo" }, { name: "Sam" }],
    });

    const byPerson = await READ_CONNECTED_LIVES.run(
      { personRef: "people/leo.md" },
      phoneCaller
    );
    expect(byPerson).toMatchObject({
      exchanges: [{ exchangeId: "pex_1" }],
      peers: [{ name: "Leo", rule: "Share free/busy and shared plans." }],
    });

    const byPeer = await READ_CONNECTED_LIVES.run({ peer: "Sam" }, phoneCaller);
    expect(byPeer).toMatchObject({
      exchanges: [{ exchangeId: "pex_2" }],
      peers: [{ name: "Sam" }],
    });

    const mismatchedBoth = await READ_CONNECTED_LIVES.run(
      { peer: "Sam", personRef: "people/leo.md" },
      phoneCaller
    );
    expect(mismatchedBoth).toMatchObject({ exchanges: [], peers: [] });
  });

  test("manage_connected_life refuses invalid join tokens and connector-off invite/join", async () => {
    await expect(
      MANAGE_CONNECTED_LIFE.run(
        { action: "join", name: "Maya", token: "not-a-valid-token" },
        phoneCaller
      )
    ).rejects.toThrow("invite code is not valid");

    const prevSettings = existsSync(SETTINGS)
      ? readFileSync(SETTINGS, "utf-8")
      : null;
    writeJson(SETTINGS, { connector: { off: true } });
    try {
      await expect(
        MANAGE_CONNECTED_LIFE.run(
          { action: "invite", name: "Maya" },
          phoneCaller
        )
      ).rejects.toThrow("connector is off");
      await expect(
        MANAGE_CONNECTED_LIFE.run(
          { action: "join", name: "Maya", token: "anything" },
          phoneCaller
        )
      ).rejects.toThrow("connector is off");
    } finally {
      if (prevSettings === null) {
        rmSync(SETTINGS, { force: true });
      } else {
        writeFileSync(SETTINGS, prevSettings);
      }
    }
  });

  test("manage_connected_life refuses non-phone callers and enforces confirmed disconnect", async () => {
    recordPairedPeer({
      endpointId: "c".repeat(64),
      name: "Leo",
      personRef: "people/leo.md",
      trust: "ask_first",
    });

    await expect(
      MANAGE_CONNECTED_LIFE.run(
        { action: "pause", peer: "Leo" },
        nonPhoneCaller
      )
    ).rejects.toThrow("phone");

    const updated = await MANAGE_CONNECTED_LIFE.run(
      {
        action: "trust",
        peer: "Leo",
        rule: "Never spoil surprises.",
        trust: "direct",
      },
      phoneCaller
    );
    expectWire("manage_connected_life", JSON.stringify(updated));
    expect(updated).toMatchObject({
      ok: true,
      peer: { rule: "Never spoil surprises.", trust: "direct" },
    });

    const paused = await MANAGE_CONNECTED_LIFE.run(
      { action: "pause", peer: "Leo" },
      phoneCaller
    );
    expect(paused).toMatchObject({ ok: true, peer: { paused: true } });

    const resumed = await MANAGE_CONNECTED_LIFE.run(
      { action: "resume", peer: "Leo" },
      phoneCaller
    );
    expect(resumed).toMatchObject({ ok: true, peer: { name: "Leo" } });
    expect(JSON.stringify(resumed)).not.toContain('"paused":true');

    await expect(
      MANAGE_CONNECTED_LIFE.run(
        { action: "disconnect", peer: "Leo" },
        phoneCaller
      )
    ).rejects.toThrow("confirmed");

    const disconnected = await MANAGE_CONNECTED_LIFE.run(
      { action: "disconnect", confirmed: true, peer: "Leo" },
      phoneCaller
    );
    expect(disconnected).toEqual({ disconnected: "Leo", ok: true });

    const after = await READ_CONNECTED_LIVES.run({}, phoneCaller);
    expect(after).toMatchObject({ peers: [] });
  });

  test("read_connected_lives filters hidden-person peers and exchanges unless includeHidden is true", async () => {
    const marksPath = join(LIFE_STATE_DIR, "chat-marks.json");
    const prevMarks = existsSync(marksPath)
      ? readFileSync(marksPath, "utf-8")
      : null;
    try {
      const leo = recordPairedPeer({
        endpointId: "d".repeat(64),
        name: "Leo",
        personRef: "person:leo",
        trust: "direct",
      });
      const sam = recordPairedPeer({
        endpointId: "e".repeat(64),
        name: "Sam",
        personRef: "person:sam",
        trust: "ask_first",
      });
      appendPeerExchange({
        at: "2026-12-25T10:00:00.000Z",
        direction: "inbound",
        exchangeId: "pex_hidden_1",
        kind: "ask",
        peerId: leo.endpointId,
        peerName: "Leo",
        text: "Secret dinner?",
      });
      appendPeerExchange({
        at: "2026-12-25T10:01:00.000Z",
        direction: "inbound",
        exchangeId: "pex_visible_1",
        kind: "ask",
        peerId: sam.endpointId,
        peerName: "Sam",
        text: "Project update?",
      });
      writeJson(marksPath, {
        changed: [],
        chats: {},
        filters: [],
        people: { "person:leo": { hiddenInLife: true } },
        seq: 1,
        sources: {},
      });

      const hiddenDefault = await READ_CONNECTED_LIVES.run({}, phoneCaller);
      expect(hiddenDefault).toMatchObject({
        exchanges: [{ exchangeId: "pex_visible_1" }],
        peers: [{ name: "Sam" }],
      });

      const directQueryHidden = await READ_CONNECTED_LIVES.run(
        { personRef: "person:leo" },
        phoneCaller
      );
      expect(directQueryHidden).toMatchObject({ exchanges: [], peers: [] });

      const revealed = await READ_CONNECTED_LIVES.run(
        { includeHidden: true },
        phoneCaller
      );
      expect(revealed).toMatchObject({
        exchanges: [
          { exchangeId: "pex_hidden_1" },
          { exchangeId: "pex_visible_1" },
        ],
        peers: [{ name: "Leo" }, { name: "Sam" }],
      });
    } finally {
      if (prevMarks === null) {
        rmSync(marksPath, { force: true });
      } else {
        writeFileSync(marksPath, prevMarks);
      }
    }
  });
});
