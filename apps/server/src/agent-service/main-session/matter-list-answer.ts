import { z } from "zod";

import { callMatterList } from "../../host/matters/running-matters-call";
import type { FencedBlock } from "../../wire/answer-blocks";
import {
  MatterListQuery,
  type MatterListRow,
} from "../../wire/matter-list-query";

const Selector = z.strictObject({ matters: MatterListQuery });
const MATTERS_SELECTOR = /^\{\s*"matters"\s*:/u;
const failed = "I couldn’t load your matters. Ask me again.";
const plain = (s: string) =>
  s
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replaceAll(/[\\`*_{}[\]()<>!|~&#]/gu, "\\$&");

function section(title: string, rows: MatterListRow[]) {
  return [
    `**${title} (${rows.length})**`,
    "",
    ...rows.map((row) => {
      const next =
        row.needsYou && row.next !== undefined ? `: ${plain(row.next)}` : "";
      return `- [${plain(row.name)}](life:${row.id})${next}`;
    }),
  ].join("\n");
}

/** Expand only the main session's selector. The wire still carries plain words or the original items array. */
export function matterListAnswer(
  f: FencedBlock,
  isOpen?: boolean
): Promise<string> | undefined {
  if (f.kind !== "items" || !MATTERS_SELECTOR.test(f.json.trimStart()))
    return undefined;
  return expand(f.json, isOpen).then((text) => `\n\n${text}\n\n`);
}

async function expand(json: string, isOpen?: boolean) {
  try {
    if (isOpen === true) return failed;
    const { matters } = Selector.parse(JSON.parse(json));
    const rows = await callMatterList(matters);
    if (!rows.length) return "No matters match.";
    const running = matters.state === "running";
    const needs = rows.filter((row) => row.needsYou);
    const rest = rows.filter((row) => !row.needsYou);
    return [
      needs.length ? section("Needs you", needs) : "",
      rest.length
        ? section(
            needs.length
              ? `Also ${matters.state}`
              : running
                ? "Running matters"
                : "Open matters",
            rest
          )
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  } catch {
    return failed;
  }
}
