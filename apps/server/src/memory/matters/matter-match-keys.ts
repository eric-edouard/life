import type { MatterNow } from "../../records/matter-event";
import {
  matterKeyOf,
  sourcesOfMatter,
  titleOfMatter,
} from "../../records/matter-event";
import { sourceRefOf } from "../corrections/deletions";
import type { MatterBatchItem } from "./matter-candidates";

const wordsOf = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Search keys only: the existing arrival matcher still decides relevance after the indexed lookup. */
export const matterMatchKeysOf = (m: MatterNow): string[] => [
  ...new Set([
    ...m.people.map((p) => `person:${p}`),
    ...[
      matterKeyOf(m),
      ...sourcesOfMatter(m).map((s) => s.ref),
      ...m.steps.flatMap((s) => s.refs.map((r) => r.ref)),
    ].map((r) => `ref:${r}`),
    ...wordsOf(`${titleOfMatter(m)} ${m.goal} ${matterKeyOf(m)}`).map(
      (w) => `word:${w}`
    ),
  ]),
];

export const arrivalMatchKeysOf = (
  items: readonly MatterBatchItem[]
): string[] => [
  ...new Set(
    items.flatMap((i) => [
      ...i.people.map((p) => `person:${p}`),
      ...[i.ref, i.matterKey, sourceRefOf(i.channel, i.ref), i.unitId]
        .filter((r) => r !== undefined)
        .map((r) => `ref:${r}`),
      ...wordsOf(i.text).map((w) => `word:${w}`),
    ])
  ),
];
