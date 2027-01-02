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
import { newestWhatsapp } from "@life/server/src/sources/whatsapp/whatsapp";
import { readWhatsappLidPhones } from "@life/server/src/sources/whatsapp/whatsapp-lids";
import { readWhatsappPictures } from "@life/server/src/sources/whatsapp/whatsapp-pictures";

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
  "apple-health.holding": () => {
    readAppleHealthHolding(root);
  },
  "apple-health.newest": () => {
    newestAppleHealth(root);
  },
  "github.newest": () => {
    newestGithub(archive);
  },
  "gmail.newest": () => {
    newestGmail(archive);
  },
  "gmail.ownAccounts": () => {
    accountsGmailReads(archive, true, []);
  },
  "imessage.holding": () => {
    readImessageHolding(join(archive, "chat.db"));
  },
  "imessage.newest": () => {
    newestImessage(join(archive, "chat.db"));
  },
  "mail.holding": () => {
    readMailHolding(mailRoot);
  },
  "mail.newest": () => {
    newestMail(mailRoot);
  },
  "mail.ownAccounts": () => {
    mailAccounts(mailRoot, join(root, "missing"));
  },
  "notes.newest": () => {
    newestNote(archive);
  },
  "phone.newest": () => {
    newestPhone(archive);
  },
  "photos.holding": () => {
    readPhotoHolding(photosRoot);
  },
  "photos.newest": () => {
    newestPhoto(photosRoot);
  },
  "screen.newest": () => {
    newestScreen(archive, root);
  },
  "whatsapp.newest": () => {
    newestWhatsapp(archive);
  },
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
    "mail.zoneSamples": () => {
      readSentMailDates(since, before, mailRoot, join(root, "missing"));
    },
    "photos.photos": () => {
      waitingPhotos(1, since, photosRoot, join(root, "missing.sqlite"));
      readSlips({ amount: 1, from: since, until: before }, photosRoot);
    },
    "photos.zoneSamples": () => {
      readPhotoOffsets(since, before, photosRoot);
    },
    "whatsapp.handleAliases": () => {
      readWhatsappLidPhones(meta, meta);
    },
    "whatsapp.pictures": () => {
      readWhatsappPictures(meta);
    },
  };
};

const bridgeRuns = async ({ root, archive }: Fixture): Promise<Runs> => {
  const meta = join(root, "metadata");
  const runs: Runs = {};
  await Promise.all(
    NETWORKS.map(async (network: Network): Promise<void> => {
      await mkdir(join(meta, network.name), { recursive: true });
      const schema =
        network.name === "whatsapp"
          ? "create table ghost (bridge_id text, id text primary key, avatar_mxc text, metadata text); create table portal (bridge_id text, id text, receiver text, mxid text, room_type text, avatar_mxc text, other_user_id text); create table user_login (bridge_id text, user_mxid text, id text); create table user_portal (bridge_id text, user_mxid text, login_id text, portal_id text, portal_receiver text); create table message (bridge_id text, room_id text, room_receiver text, sender_id text); create table whatsmeow_lid_map (lid text primary key, pn text)"
          : "create table ghost (id text primary key, avatar_mxc text, metadata text); create table portal (mxid text, room_type text, avatar_mxc text);";
      prepareDb(bridgeDbFile(network.name, meta), schema);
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
};

/** Each bridged network's metadata reads: they share one archive and one reader, so one more network is no new row. */
const BRIDGED_METADATA_BASELINE: Record<string, Record<string, number>> = {
  holding: { "SCAN messages USING COVERING INDEX messages_by_at": 1 },
  newest: {},
  pictures: {},
};
export const bridgedMetadataPlans = () =>
  Object.fromEntries(
    NETWORKS.filter((n) => n.name !== "whatsapp").flatMap(({ name }) =>
      Object.entries(BRIDGED_METADATA_BASELINE).map(([member, plans]) => [
        `${name}.${member}`,
        Object.fromEntries(
          Object.entries(plans).map(([plan, times]) => [
            `${name}.${member}: ${plan}`,
            times,
          ])
        ),
      ])
    )
  );
