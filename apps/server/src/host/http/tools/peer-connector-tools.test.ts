import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/server";

import { SECRET_DIRS } from "../../../core/secret";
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
    rmSync(peerDir(), { force: true, recursive: true });
  });

  afterEach(() => {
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
});
