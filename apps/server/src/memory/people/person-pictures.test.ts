import { expect, test } from "bun:test";

import { PICTURE_PX, pictureFileOf } from "../identity/party";
import {
  mergeFailedPictureSources,
  personPicturesOf,
  pictureIdOf,
} from "./person-pictures";

const DIGEST = /^[0-9a-f]{32}$/;
const jpg = (n: number) => new Uint8Array([0xff, 0xd8, n]);
const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, n]);

test("Contacts first, then each source in order, the same picture once; one no handle places is no person's", () => {
  const unplaced = jpg(9);
  const { chats, files, handles, index } = personPicturesOf(
    [{ bytes: jpg(1), card: { handles: [], id: "card-anna" } }],
    [
      {
        pictures: [
          { bytes: png(2), handles: ["+15550001"] },
          { bytes: jpg(1), handles: ["+15550001"] },
          { bytes: unplaced, handles: ["+15559999"] },
        ],
        source: "whatsapp",
      },
      {
        pictures: [{ bytes: jpg(3), handles: ["anna.ig"] }],
        source: "instagram",
      },
    ],
    {
      ownerOfCard: (card) =>
        card.id === "card-anna" ? "person:anna" : undefined,
      resolve: (h) =>
        h === "+15550001" || h === "anna.ig" ? "person:anna" : null,
    }
  );
  expect(index["person:anna"]).toEqual([
    { id: pictureIdOf(jpg(1)), source: "contacts" },
    { id: pictureIdOf(png(2)), source: "whatsapp" },
    { id: pictureIdOf(jpg(3)), source: "instagram" },
  ]);
  expect(Object.keys(index)).toEqual(["person:anna"]);
  // unplaced-chat-shows-network-picture: it is its handle's picture on that source; a placed one never is.
  expect([handles, chats]).toStrictEqual([
    { whatsapp: { "+15559999": pictureIdOf(unplaced) } },
    {},
  ]);
  expect(files.size).toBe(4);
});

test("a picture's id is its original bytes' digest alone, whatever their format", () => {
  expect(pictureIdOf(jpg(1))).toMatch(DIGEST);
  expect(pictureIdOf(png(1))).toMatch(DIGEST);
  expect(pictureIdOf(jpg(1))).not.toBe(pictureIdOf(jpg(2)));
});

test("a kept picture's file names its size, so an older full-size file of the same id is never served as it", () => {
  const id = pictureIdOf(jpg(1));
  expect(pictureFileOf(id)).toBe(`${id}-${PICTURE_PX}.jpg`);
  expect(pictureFileOf(id)).not.toBe(`${id}.jpg`);
});

test("person-pictures-carry-over-on-error: a failing source preserves its earlier avatars without wiping them", () => {
  const waId = pictureIdOf(jpg(1));
  const contactId = pictureIdOf(jpg(2));
  const goneId = pictureIdOf(jpg(3));
  const { kept, people } = mergeFailedPictureSources(
    {
      chats: {},
      handles: {},
      people: { "person:anna": [{ id: waId, source: "whatsapp" }] },
    },
    {
      chats: {},
      handles: {},
      people: {
        "person:anna": [
          { id: contactId, source: "contacts" },
          { id: goneId, source: "contacts" },
          { id: waId, source: "whatsapp" },
        ],
        // Regression case person-pictures-carry-over-current: merged or removed since, so its pictures go.
        "person:merged": [{ id: contactId, source: "contacts" }],
      },
    },
    new Set(["contacts"]),
    (file) => file === pictureFileOf(contactId),
    (ref) => ref === "person:anna"
  );
  expect(people).toEqual({
    "person:anna": [
      { id: waId, source: "whatsapp" },
      { id: contactId, source: "contacts" },
    ],
  });
  expect(kept.has(pictureFileOf(waId))).toBe(true);
  expect(kept.has(pictureFileOf(contactId))).toBe(true);
  expect(kept.has(pictureFileOf(goneId))).toBe(false);
});

const GROUP = "chat:whatsapp|120363000000000001@g.us";
const OTHER_GROUP = "chat:line|!family:life.local";

test("a group chat's own picture is kept as a chat picture by its chat ref, never placed on a person", () => {
  const { chats, files, index } = personPicturesOf(
    [],
    [
      {
        pictures: [
          { bytes: jpg(4), chat: "120363000000000001@g.us", handles: [] },
          { bytes: jpg(5), handles: ["+15550001"] },
        ],
        source: "whatsapp",
      },
    ],
    { ownerOfCard: () => undefined, resolve: () => "person:anna" }
  );
  expect(chats).toEqual({ [GROUP]: pictureIdOf(jpg(4)) });
  expect(index).toEqual({
    "person:anna": [{ id: pictureIdOf(jpg(5)), source: "whatsapp" }],
  });
  // The same 216 px JPEG under its digest id as a person's.
  expect(files.has(pictureIdOf(jpg(4)))).toBe(true);
});

test("a group whose picture is removed loses its entry; a source failing for a pass keeps its group and handle pictures and files", () => {
  const lineId = pictureIdOf(jpg(6));
  const waId = pictureIdOf(jpg(7));
  const previous = {
    chats: { [GROUP]: waId, [OTHER_GROUP]: lineId },
    handles: { line: { "u:bo": lineId }, whatsapp: { "+15559999": waId } },
    people: {},
  };
  // LINE failed this pass, WhatsApp read fine and no longer shows its group's picture.
  const { chats, handles, kept } = mergeFailedPictureSources(
    { chats: {}, handles: {}, people: {} },
    previous,
    new Set(["line"]),
    () => true,
    () => false
  );
  expect(chats).toEqual({ [OTHER_GROUP]: lineId });
  expect(handles).toStrictEqual({ line: { "u:bo": lineId } });
  expect(kept.has(pictureFileOf(lineId))).toBe(true);
  expect(kept.has(pictureFileOf(waId))).toBe(false);
});
