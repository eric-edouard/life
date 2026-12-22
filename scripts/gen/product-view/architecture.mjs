// Primary homes for browsing code. Journey references are many-to-many and resolved separately.
const paths = {
  record: [
    "apps/ios/Kit/Sources/{Capture,CaptureTypes,AudioPipeline,PendantProtocol,SourceStore,Upload,Timeline,ServerAPI}/**",
    "apps/ios/Life/{Pendant,Sync,Intents}/**",
    "apps/ios/Watch",
    "apps/android/**/{Omi*,Outbox*,BootReceiver*,Sync*,Drained*,Uploader*}.kt",
    "apps/voice-server/src/{phone,thin-phone,cut}/**",
    "apps/voice-server/src/routes/speech.ts",
  ],
  audio: [
    "apps/voice-server",
    "packages/voice-db",
    "apps/ios/Life/Dictation",
    "apps/ios/Kit/Sources/FieldDictation",
  ],
  chats: [
    "apps/server/src/sources/{archive,bridges,imessage,instagram,matrix,whatsapp}/**",
    "apps/server/src/host/processes/archive*",
  ],
  mail: [
    "apps/server/src/sources/{mail,notes,formats}/**",
    "apps/server/src/memory/units/message-files*",
  ],
  context: [
    "apps/server/src/sources/{calendar,health,phone,photos,screen}/**",
    "apps/ios/Life/Health",
    "apps/ios/Kit/Sources/Health",
    "apps/server/src/host/watcher/describe-photos*",
  ],
  imports: [
    "apps/server/src/sources/{assistants,github}/**",
    "apps/server/src/memory/intake/imports*",
    "apps/server/src/host/backups/import-data*",
    "apps/server/src/host/night/backfill*",
    "apps/server/src/host/integrations/backfill-estimate*",
    "apps/server/src/memory/historical*",
  ],
  originals: [
    "apps/server/src/memory/{units,time,intake,store}/**",
    "apps/server/src/voice-server",
    "apps/server/src/phone-push",
    "apps/server/src/sources/voice",
    "apps/server/src/host/watcher/watch*",
  ],
  reconstruct: [
    "apps/server/src/memory/{episodes,observations,runs}/**",
    "apps/server/src/host/night",
    "apps/server/src/host/outputs/{past-calendar,report}*",
    "apps/server/src/memory/units/quote-check*",
  ],
  people: [
    "apps/server/src/memory/{identity,people}/**",
    "apps/server/src/sources/contacts",
    "apps/voice-server/src/{speakers,naming,voices}/**",
    "apps/voice-identity",
    "apps/ios/Life/People",
    "apps/server/src/host/http/tools/directory*",
  ],
  meaning: [
    "apps/server/src/memory/{pages,matters,observer,communication-styles}/**",
    "apps/server/src/host/matters",
  ],
  find: [
    "apps/server/src/memory/{reads,lookups,index,search,refs}/**",
    "apps/server/src/host/search",
    "apps/voice-server/src/{reads,search}/**",
    "apps/server/src/host/http/tools/memory-read*",
    "apps/ios/Life/Playback",
  ],
  correct: [
    "apps/server/src/memory/corrections",
    "apps/server/src/host/acts/deletion*",
    "apps/server/src/host/http/tools/memory-correction*",
  ],
  answers: [
    "apps/server/src/agent-service/main-session",
    "apps/server/src/memory/asks",
    "apps/ios/Life/{Field,Thread,Blocks}/**",
    "apps/ios/Kit/Sources/LifeThreadState",
    "apps/server/src/host/http/tools/agent-tools*",
    "apps/android/**/Thread*.kt",
  ],
  decisions: [
    "apps/server/src/host/{owner-requests,inbox,life-thread,site-sign-in}/**",
    "apps/server/src/agent-service/owner-requests",
    "apps/server/src/memory/owner-requests",
    "apps/server/src/memory/needs-owner",
    "apps/push-relay",
    "apps/ios/Notification*/**",
    "apps/ios/Life/Items",
    "apps/server/src/host/http/tools/owner-request*",
    "apps/ios/Kit/Sources/LifeActions",
  ],
  inbox: [
    "apps/server/src/host/{messaging,bridges}/**",
    "apps/ios/Life/Messaging",
    "apps/ios/Kit/Sources/LifeMessaging",
    "apps/server/src/host/http/tools/messaging*",
  ],
  send: [
    "apps/server/src/memory/owner-requests/{draft-*,owner-request-send*}",
    "apps/server/src/memory/needs-owner/{hand-edit*,answered-himself*}",
    "apps/server/src/sources/mail/gmail-send*",
    "apps/server/src/sources/matrix/matrix-send*",
    "apps/server/src/sources/imessage/imessage-app*",
    "apps/server/src/host/messaging/translate-text*",
  ],
  commitments: [
    "apps/server/src/{payments,todo-list}/**",
    "apps/server/src/memory/{appointments,ledger}/**",
    "apps/server/src/host/acts/change-todo*",
    "apps/server/src/host/watcher/todo-list*",
    "apps/server/src/host/outputs/appointments*",
    "apps/server/src/host/owner-requests/{done-seen,owner-request-event-calendar}*",
    "apps/server/src/host/http/tools/{todo-list,money,appointment}*",
  ],
  delegate: [
    "apps/server/src/{agent-service,agent-service-reads}/**",
    "apps/server/src/host/agents",
    "apps/claude-plugin",
  ],
  access: [
    "apps/server/src/host/{setup,connector,http}/**",
    "apps/web-relay",
    "apps/ios/Life/{Connection,Connector,Onboarding}/**",
    "apps/ios/Kit/Sources/{MacLink,LifeOnboarding,LifeTransport}/**",
  ],
  preferences: [
    "apps/server/src/host/settings",
    "apps/ios/Life/{Settings,Profile}/**",
    "apps/server/src/core/preferences*",
    "apps/server/src/host/health/spending*",
    "apps/ios/Kit/Sources/OwnerSettings",
    "apps/server/src/host/http/tools/setting*",
  ],
  recovery: [
    "apps/server/src/host/backups",
    "apps/voice-server/src/backup",
    "apps/ios/Life/Export",
    "apps/ios/Kit/Sources/Export",
  ],
};

const support = [
  {
    id: "platform",
    parent: "shared",
    label: "Platform code",
    kind: "library",
    summary:
      "Common services, records and app foundations. Placement outside the pilot is provisional.",
    paths: ["apps", "packages"],
  },
  {
    id: "tooling",
    parent: "shared",
    label: "Development tools",
    kind: "script",
    summary: "Build, check and explore Life.",
    paths: [
      "scripts",
      "tools",
      "docs",
      "assets",
      ".claude",
      "apps/design",
      "*",
    ],
  },
  {
    id: "checks",
    parent: "shared",
    label: "Cross-product tests",
    kind: "test",
    summary: "Check behavior across screens and services.",
    paths: [
      "apps/ios/Kit/Tests",
      "apps/ios/LifeE2E",
      "scripts/e2e",
      "apps/server/src/test-data",
    ],
  },
];

export const architecture = (areas, steps, walks) => {
  const nodes = areas.flatMap(({ id, title, question, groups }) => [
    {
      id,
      label: title,
      summary: question,
      kind: {
        capture: "ui",
        memorize: "data",
        act: "worker",
        shared: "config",
      }[id],
    },
    ...groups.map((group) => ({
      id: group.id,
      parent: id,
      label: group.title,
      summary: group.summary,
      details: group.body,
      kind: "feature",
      paths: paths[group.id],
    })),
  ]);
  return {
    project: {
      name: "Life",
      summary: "From a recording to a memory to a decision.",
    },
    nodes: [...nodes, ...support],
    flows: [
      ...walks.map(({ id, title, steps: stops }) => ({
        id,
        title,
        steps: stops.map(({ node, sources, title: note }) => ({
          node: node ?? sources[0],
          note,
        })),
      })),
      {
        id: "promise",
        title: "Follow a spoken promise",
        steps: steps.map(({ node, note }) => ({ node, note })),
      },
    ],
  };
};
