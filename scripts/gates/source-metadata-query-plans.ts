// Companion fixtures for the metadata, status and photo readers. These never open the owner's stores.
import { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { newestBridged } from "@life/server/src/sources/bridges/bridged";
import { newestGithub } from "@life/server/src/sources/github/github";
import {
  newestAppleHealth,
  readAppleHealthHolding,
} from "@life/server/src/sources/health/apple-health";
import {
  newestImessage,
  readImessageChatPictures,
  readImessageHolding,
  readSharedPictures,
} from "@life/server/src/sources/imessage/imessage";
import {
  accountsGmailReads,
  newestGmail,
} from "@life/server/src/sources/mail/gmail-archive";
import {
  mailAccounts,
  newestMail,
  readMailHolding,
  readSentMailDates,
} from "@life/server/src/sources/mail/mail";
import {
  bridgeDbFile,
  chatPicturesOf,
  ghostPicturesOf,
} from "@life/server/src/sources/matrix/matrix-homeserver";
import { newestNote } from "@life/server/src/sources/notes/notes";
import { newestPhone } from "@life/server/src/sources/phone/phone";
import {
  newestPhoto,
  readPhotoHolding,
  readPhotoOffsets,
  readSlips,
  waitingPhotos,
} from "@life/server/src/sources/photos/photos";
import { newestScreen } from "@life/server/src/sources/screen/screen";
import type { Network } from "@life/server/src/sources/shared/networks";
import { NETWORKS } from "@life/server/src/sources/shared/networks";
import {
  newestWhatsapp,
  readWhatsappPushName,
} from "@life/server/src/sources/whatsapp/whatsapp";
import { readWhatsappLidPhones } from "@life/server/src/sources/whatsapp/whatsapp-lids";
import { readWhatsappChatPictures } from "@life/server/src/sources/whatsapp/whatsapp-pictures";

type Runs = Record<string, () => void>;
interface Fixture {
  archive: string;
  before: Date;
  mailRoot: string;
  photosRoot: string;
  root: string;
  since: Date;
}

const prepareDb = (path: string, sql: string): void => {
  using db = new Database(path);
  db.run(sql);
};

const prepareMetadata = async ({ root, archive }: Fixture): Promise<void> => {
  await Promise.all(
    ["metadata", "nicknames", "sync"].map((dir) => mkdir(join(root, dir)))
  );
  prepareDb(
    join(archive, "chat.db"),
    "alter table chat add column style integer; alter table chat add column properties blob"
  );
  prepareDb(
    join(root, "nicknames/nicknameRecordsStore.db"),
    "create table kvtable (key text primary key, value blob)"
  );
  prepareDb(
    join(root, "metadata/ChatStorage.sqlite"),
    "create table ZWAPROFILEPICTUREITEM (Z_PK integer primary key, ZJID text, ZPATH text); create table ZWAPROFILEPUSHNAME (ZJID text, ZPUSHNAME text)"
  );
  prepareDb(
    join(root, "metadata/ContactsV2.sqlite"),
    "create table ZWAADDRESSBOOKCONTACT (ZLID text, ZPHONENUMBER text)"
  );
  prepareDb(
    join(root, "sync/sync.db"),
    "create table DevicePeer (device_identifier text, me integer, platform integer); insert into DevicePeer values ('test-device', 1, 3)"
  );
};

const statusRuns = ({
  root,
  archive,
  mailRoot,
  photosRoot,
}: Fixture): Runs => ({
  "apple-health.holding": readAppleHealthHolding.bind(undefined, root),
  "apple-health.newest": newestAppleHealth.bind(undefined, root),
  "github.newest": newestGithub.bind(undefined, archive),
  "gmail.newest": newestGmail.bind(undefined, archive),
  "gmail.ownAccounts": accountsGmailReads.bind(undefined, archive, true, []),
  "imessage.holding": readImessageHolding.bind(
    undefined,
    join(archive, "chat.db")
  ),
  "imessage.newest": newestImessage.bind(undefined, join(archive, "chat.db")),
  "mail.holding": readMailHolding.bind(undefined, mailRoot),
  "mail.newest": newestMail.bind(undefined, mailRoot),
  "mail.ownAccounts": mailAccounts.bind(
    undefined,
    mailRoot,
    join(root, "missing")
  ),
  "notes.newest": newestNote.bind(undefined, archive),
  "phone.newest": newestPhone.bind(undefined, archive),
  "photos.holding": readPhotoHolding.bind(undefined, photosRoot),
  "photos.newest": newestPhoto.bind(undefined, photosRoot),
  "screen.newest": newestScreen.bind(undefined, archive, root),
  "whatsapp.newest": newestWhatsapp.bind(undefined, archive),
});

const detailRuns = ({
  root,
  archive,
  mailRoot,
  photosRoot,
  since,
  before,
}: Fixture): Runs => {
  const meta = join(root, "metadata");
  return {
    "imessage.pictures": () => {
      readSharedPictures(join(root, "nicknames"));
      readImessageChatPictures(join(archive, "chat.db"));
    },
    "mail.zoneSamples": () =>
      readSentMailDates(since, before, mailRoot, join(root, "missing")),
    "photos.photos": () => {
      waitingPhotos(1, since, photosRoot, join(root, "missing.sqlite"));
      readSlips({ amount: 1, from: since, until: before }, photosRoot);
    },
    "photos.zoneSamples": () => readPhotoOffsets(since, before, photosRoot),
    "whatsapp.handleAliases": () => readWhatsappLidPhones(meta, meta),
    "whatsapp.pictures": () => {
      readWhatsappChatPictures(meta);
      ghostPicturesOf("whatsapp", (id) => [id], meta, meta);
    },
    "whatsapp.shownNameOf": () => readWhatsappPushName("1@lid", meta, meta),
  };
};

const bridgeRuns = async ({ root, archive }: Fixture): Promise<Runs> => {
  const meta = join(root, "metadata");
  const runs: Runs = {};
  await Promise.all(
    NETWORKS.map(async (network: Network): Promise<void> => {
      await mkdir(join(meta, network.name), { recursive: true });
      const schema =
        "create table ghost (id text primary key, avatar_mxc text, metadata text); create table portal (mxid text, room_type text, avatar_mxc text);";
      prepareDb(
        bridgeDbFile(network.name, meta),
        schema +
          (network.name === "whatsapp"
            ? "create table whatsmeow_lid_map (lid text primary key, pn text)"
            : "")
      );
      if (network.name !== "whatsapp") {
        runs[`${network.name}.newest`] = (): void => {
          newestBridged(network.name, archive);
        };
        runs[`${network.name}.pictures`] = (): void => {
          ghostPicturesOf(network.name, (id) => [id], meta, meta);
          chatPicturesOf(network.name, meta, meta);
        };
      }
    })
  );
  return runs;
};

export const metadataRuns = async (fixture: Fixture): Promise<Runs> => {
  await prepareMetadata(fixture);
  return {
    ...statusRuns(fixture),
    ...detailRuns(fixture),
    ...(await bridgeRuns(fixture)),
  };
};

// Holdings answer an exact count of all stored items, not a routine intake/wake window. Keep their metadata-only
// aggregate scans explicit. The newest readers, in contrast, must seek through an existing index.
export const METADATA_BASELINE: Record<string, Record<string, number>> = {
  "apple-health.holding": {
    "apple-health.holding: SCAN measurements USING COVERING INDEX measurements_start": 1,
  },
  "apple-health.newest": {},
  "github.holding": {
    "github.holding: SCAN messages USING COVERING INDEX messages_by_at": 1,
  },
  "github.newest": {},
  "gmail.holding": {
    "gmail.holding: SCAN messages USING COVERING INDEX messages_at": 1,
  },
  "gmail.newest": {},
  "gmail.ownAccounts": {},
  "imessage.holding": { "imessage.holding: SCAN message": 1 },
  "imessage.newest": {},
  "imessage.pictures": {},
  "mail.holding": {
    "mail.holding: SCAN messages USING COVERING INDEX messages_date_received_index": 1,
  },
  "mail.newest": {},
  "mail.ownAccounts": {},
  "mail.zoneSamples": { "mail.zoneSamples: CORRELATED SCALAR SUBQUERY 1": 1 },
  "notes.holding": {
    "notes.holding: SCAN versions USING COVERING INDEX versions_by_at": 1,
  },
  "notes.newest": {},
  "phone.holding": {
    "phone.holding: SCAN calls USING COVERING INDEX calls_by_at": 1,
  },
  "phone.newest": {},
  "photos.holding": {},
  "photos.newest": {},
  "photos.photos": {},
  "photos.zoneSamples": {},
  "screen.holding": {
    "screen.holding: SCAN events USING COVERING INDEX events_by_at": 1,
  },
  "screen.newest": {},
  "whatsapp.handleAliases": {},
  "whatsapp.holding": {
    "whatsapp.holding: SCAN messages USING COVERING INDEX messages_by_at": 1,
  },
  "whatsapp.newest": {},
  "whatsapp.pictures": {},
  "whatsapp.shownNameOf": {},
  "instagram.holding": {
    "instagram.holding: SCAN messages USING COVERING INDEX messages_by_at": 1,
  },
  "instagram.newest": {},
  "instagram.pictures": {},
  "line.holding": {
    "line.holding: SCAN messages USING COVERING INDEX messages_by_at": 1,
  },
  "line.newest": {},
  "line.pictures": {},
  "linkedin.holding": {
    "linkedin.holding: SCAN messages USING COVERING INDEX messages_by_at": 1,
  },
  "linkedin.newest": {},
  "linkedin.pictures": {},
  "messenger.holding": {
    "messenger.holding: SCAN messages USING COVERING INDEX messages_by_at": 1,
  },
  "messenger.newest": {},
  "messenger.pictures": {},
  "telegram.holding": {
    "telegram.holding: SCAN messages USING COVERING INDEX messages_by_at": 1,
  },
  "telegram.newest": {},
  "telegram.pictures": {},
};
