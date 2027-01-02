import "./only-in-tests";

// Literal made-up pre-B-BASE lines. The 28 baseline rows were captured from the baseline test source, not rebuilt by today’s fixture factories.
export const HISTORICAL_STORED_LINES = [
  {
    line: '{"agent":"made-up-agent","arrivals":[],"at":"2026-10-09T10:00:00.000Z","dollars":0,"path":"made-up-session.jsonl","session":"made-up-session"}',
    name: "WakePointer",
    reject:
      '{"agent":"made-up-agent","arrivals":[],"at":"2026-10-09T10:00:00.000Z","dollars":"not a number","path":"made-up-session.jsonl","session":"made-up-session"}',
    source: "5cb86cd05:core/replay.ts",
  },
  {
    line: '{"date":"2026-10-09","end":"2026-10-09T10:20:00.000Z","hash":"0123456789abcdef","id":"unit_000000000001","key":"conv-1","people":[],"refs":["conv-1#0-2"],"schemaVersion":1,"source":"voice","start":"2026-10-09T10:00:00.000Z","stats":{"chars":10,"fromMe":0,"items":3},"title":"Shop repairs"}',
    name: "Unit",
    reject:
      '{"date":"2026-10-09","end":"2026-10-09T10:20:00.000Z","id":"unit_000000000001","key":"conv-1","people":[],"refs":["conv-1#0-2"],"schemaVersion":1,"source":"voice","start":"2026-10-09T10:00:00.000Z","stats":{"chars":10,"fromMe":0,"items":3},"title":"Shop repairs"}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"area":null,"hash":"0123456789abcdef","importance":2,"madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"reason":"r","schemaVersion":1,"topics":[],"type":"to_do","unit":"unit_000000000001","when":null}',
    name: "Verdict",
    reject:
      '{"area":null,"hash":"0123456789abcdef","importance":2,"madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"reason":"r","schemaVersion":1,"topics":[],"type":"to_do","when":null}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"hash":"0123456789abcdef","ref":"file:made-up","schemaVersion":1}',
    name: "FileEntry",
    reject: '{"hash":"0123456789abcdef","schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"from":"2026-10-09T10:00:00.000Z","schemaVersion":1,"tz":"Asia/Jakarta"}',
    name: "Zone",
    reject: '{"from":"2026-10-09T10:00:00.000Z","schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"important":true,"unitId":"unit_000000000001"}',
    name: "MemoryLabel",
    reject: '{"important":true}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"copies":[],"day":"2026-10-09","end":null,"id":"ep_0123456789ab","importance":2,"madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"people":[{"ref":"person:made-up-ann","role":"with"}],"place":null,"schemaVersion":1,"start":"2026-10-09 10:00","title":"A made-up dinner","units":["unit_000000000001"],"what":"A made-up dinner happened.","within":null}',
    name: "Episode",
    reject:
      '{"copies":[],"day":"2026-10-09","end":null,"id":"ep_0123456789ab","importance":2,"madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"people":[{"ref":"person:made-up-ann","role":"with"}],"place":null,"schemaVersion":1,"start":"2026-10-09 10:00","units":["unit_000000000001"],"what":"A made-up dinner happened.","within":null}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"built":"2026-10-09T10:00:00.000Z","inputs":"0123456789abcdef","madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"parts":[{"cites":["ep_0123456789ab"],"markdown":"A made-up state."}],"schemaVersion":2,"shown":[],"subject":"person:made-up-ann"}',
    name: "Situation",
    reject:
      '{"built":"2026-10-09T10:00:00.000Z","inputs":"0123456789abcdef","madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"parts":[{"cites":["ep_0123456789ab"],"markdown":"A made-up state."}],"schemaVersion":2,"shown":[]}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"built":"2026-10-09T10:00:00.000Z","gist":"A made-up gist.","inputs":"0123456789abcdef","lines":[{"facet":"traits","quotes":[{"at":"2026-10-09T10:00:00.000Z","text":"a made-up quote"}],"text":"A made-up trait."}],"madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"page":"person:made-up-ann","schemaVersion":2}',
    name: "Persona",
    reject:
      '{"built":"2026-10-09T10:00:00.000Z","inputs":"0123456789abcdef","lines":[{"facet":"traits","quotes":[{"at":"2026-10-09T10:00:00.000Z","text":"a made-up quote"}],"text":"A made-up trait."}],"madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"page":"person:made-up-ann","schemaVersion":2}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"months":[{"built":"2026-10-09T10:00:00.000Z","inputs":"0123456789abcdef","madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"month":"2026-09","parts":[{"quotes":[{"at":"2026-10-09T10:00:00.000Z","text":"a made-up quote","writer":"owner"}],"summary":"A made-up month."}]}],"schemaVersion":1,"story":null}',
    name: "History",
    reject: '{"schemaVersion":1,"story":null}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"built":"2026-10-09T10:00:00.000Z","inputs":"0123456789abcdef","lines":[{"kind":null,"quotes":[{"at":"2026-10-09T10:00:00.000Z","text":"a made-up quote"}],"text":"A made-up habit.","writer":"owner"}],"madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"page":"person:made-up-ann","schemaVersion":2}',
    name: "CommunicationStyle",
    reject:
      '{"built":"2026-10-09T10:00:00.000Z","inputs":"0123456789abcdef","lines":[{"kind":null,"quotes":[{"at":"2026-10-09T10:00:00.000Z","text":"a made-up quote"}],"text":"A made-up habit.","writer":"owner"}],"madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"schemaVersion":2}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","from":"2026-10-01","schemaVersion":1,"sources":["voice"],"to":"2026-10-09"}',
    name: "Published",
    reject:
      '{"at":"2026-10-09T10:00:00.000Z","from":"2026-10-01","schemaVersion":1,"sources":["voice"]}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"messages":["whatsapp|made-up-1"],"promptDigest":"0123456789abcdef","read":"conversation_summary","reply":{"summary":"A made-up summary."},"schemaVersion":1,"starts":[0]}',
    name: "ModelAnalysisResult",
    reject:
      '{"at":"2026-10-09T10:00:00.000Z","madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"messages":["whatsapp|made-up-1"],"read":"conversation_summary","reply":{"summary":"A made-up summary."},"schemaVersion":1,"starts":[0]}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"appointments":[{"allDay":false,"end":"2026-10-12 11:00","id":"apt_0123456789ab","observations":["obs_0123456789ab"],"place":null,"start":"2026-10-12 10:00","timeGuessed":false,"title":"A made-up meeting","zone":null}],"built":"2026-10-09T10:00:00.000Z","inputs":"0123456789abcdef","madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"schemaVersion":1}',
    name: "Appointments",
    reject:
      '{"appointments":[{"allDay":false,"end":"2026-10-12 11:00","id":"apt_0123456789ab","observations":["obs_0123456789ab"],"place":null,"start":"2026-10-12 10:00","timeGuessed":false,"title":"A made-up meeting","zone":null}],"inputs":"0123456789abcdef","madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"appointment":"apt_0123456789ab","at":"2026-10-09T10:00:00.000Z","calendar":"made-up-calendar","event":"made-up-event","observations":["obs_0123456789ab"],"op":"created","schemaVersion":1}',
    name: "AppointmentEvent",
    reject:
      '{"at":"2026-10-09T10:00:00.000Z","calendar":"made-up-calendar","event":"made-up-event","observations":["obs_0123456789ab"],"op":"created","schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"after":{"list":"Travel","title":"Buy checked baggage"},"at":"2026-10-15T10:00:00.000Z","id":"entry_0123456789ab","instruction":{"at":"2026-10-15T09:59:00.000Z","quote":"write that down in the to-dos","ref":"job-1:3@2026-10-15T09:59:00.000Z"},"kind":"add","result":"ok","schemaVersion":1,"target":"reminder:12","via":"session","why":"he asked"}',
    name: "LedgerEntry",
    reject:
      '{"after":{"list":"Travel","title":"Buy checked baggage"},"at":"2026-10-15T10:00:00.000Z","id":"entry_0123456789ab","instruction":{"at":"2026-10-15T09:59:00.000Z","quote":"write that down in the to-dos","ref":"job-1:3@2026-10-15T09:59:00.000Z"},"kind":"add","result":"ok","schemaVersion":1,"via":"session","why":"he asked"}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"act":"setting","allowedBy":"his tap","at":"2026-10-09T10:00:00.000Z","ref":"made-up.key","schemaVersion":1,"what":"a made-up change"}',
    name: "OwnerChange",
    reject:
      '{"act":"setting","allowedBy":"his tap","at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"what":"a made-up change"}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","date":"2026-10-12","group":"episodes","kind":"fact","ref":"obs_00000000000a","schemaVersion":1,"source":"whatsapp","text":"A made-up statement.","units":["unit_000000000001"]}',
    name: "FactCheck",
    reject:
      '{"at":"2026-10-09T10:00:00.000Z","date":"2026-10-12","group":"episodes","kind":"fact","schemaVersion":1,"source":"whatsapp","text":"A made-up statement.","units":["unit_000000000001"]}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"answer":"true","at":"2026-10-09T10:00:00.000Z","ref":"obs_00000000000a","schemaVersion":1}',
    name: "FactCheckAnswer",
    reject:
      '{"answer":"true","at":"2026-10-09T10:00:00.000Z","schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"answered":1,"at":"2026-10-09T10:00:00.000Z","contradicted":0,"gone":0,"held":1,"missed":0,"restated":0,"run":"r1","schemaVersion":1,"trues":1,"ungraded":0}',
    name: "EvalScore",
    reject:
      '{"answered":1,"at":"2026-10-09T10:00:00.000Z","contradicted":0,"gone":0,"held":1,"missed":0,"restated":0,"schemaVersion":1,"trues":1,"ungraded":0}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","icon":null,"inputs":"0123456789abcdef","madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"schemaVersion":1}',
    name: "IconPick",
    reject:
      '{"at":"2026-10-09T10:00:00.000Z","icon":null,"madeBy":{"engine":"claude","model":"m","prompt":"p","run":"r1"},"schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"changed":[],"chats":{},"people":{},"seq":0,"sources":{}}',
    name: "ChatMarksFile",
    reject: '{"changed":[],"chats":{},"people":{},"sources":{}}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"calls":[],"chats":{}}',
    name: "FilterReadingsFile",
    reject: '{"chats":{}}',
    source: "#3316's replacement:records/chat-filter-reading.ts",
  },
  {
    line: '{"chats":{},"seq":0}',
    name: "ChatReadThroughFile",
    reject: '{"chats":{}}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","chat":"made-up-chat","fromMe":false,"id":"made-up-1","sender":"made-up-sender","source":"whatsapp","text":"A made-up message."}',
    name: "SourceEvent",
    reject:
      '{"at":"2026-10-09T10:00:00.000Z","fromMe":false,"id":"made-up-1","sender":"made-up-sender","source":"whatsapp","text":"A made-up message."}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"people":[],"schemaVersion":1}',
    name: "PeopleFile",
    reject: '{"schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"organizations":[],"schemaVersion":1}',
    name: "OrganizationsFile",
    reject: '{"schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"chats":[],"schemaVersion":1}',
    name: "ChatsFile",
    reject: '{"schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"areas":[],"schemaVersion":1}',
    name: "AreasFile",
    reject: '{"schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"area":"made-up-area","id":"made-up-project","name":"A made-up project","schemaVersion":1,"status":"active"}',
    name: "Project",
    reject:
      '{"area":"made-up-area","id":"made-up-project","name":"A made-up project","schemaVersion":1}',
    source: "5cb86cd05:records/stored-lines.test.ts",
  },
  {
    line: '{"area":null,"at":"2026-10-09T10:00:00Z","confidence":1,"date":"2026-10-09","id":"obs_0123456789ab","importance":1,"madeBy":{"engine":"claude","model":"m","prompt":"memory-extract.v1","run":"r1","unitHash":"0123456789abcdef"},"quote":"A made-up quote.","schemaVersion":1,"source":{"channel":"whatsapp","ref":"old-made-up-message"},"speaker":"person:avery","subjects":["person:avery"],"text":"A made-up fact.","type":"about_a_person","tz":"UTC","unit":"unit_000000000001","validFrom":null,"validTo":null,"when":null}',
    name: "Observation",
    reject:
      '{"area":null,"at":"2026-10-09T10:00:00Z","confidence":1,"date":"2026-10-09","id":"obs_0123456789ab","importance":1,"madeBy":{"engine":"claude","model":"m","prompt":"memory-extract.v1","run":"r1","unitHash":"0123456789abcdef"},"quote":"A made-up quote.","schemaVersion":99,"source":{"channel":"whatsapp","ref":"old-made-up-message"},"speaker":"person:avery","subjects":["person:avery"],"text":"A made-up fact.","type":"about_a_person","tz":"UTC","unit":"unit_000000000001","validFrom":null,"validTo":null,"when":null,"extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"at":"2026-10-09T10:00:00Z","observations":0,"prompt":"memory-extract.v1","run":"r1","schemaVersion":1,"unit":"unit_000000000001","unitHash":"0123456789abcdef"}',
    name: "Extracted",
    reject:
      '{"at":"2026-10-09T10:00:00Z","observations":0,"prompt":"memory-extract.v1","run":"r1","schemaVersion":99,"unit":"unit_000000000001","unitHash":"0123456789abcdef","extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"at":"2026-10-09T10:00:00Z","date":"2026-10-09","nameAsWritten":"Avery","schemaVersion":1,"unit":"unit_000000000001","via":"model"}',
    name: "Unresolved",
    reject:
      '{"at":"2026-10-09T10:00:00Z","date":"2026-10-09","nameAsWritten":"Avery","schemaVersion":99,"unit":"unit_000000000001","via":"model","extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"at":"2026-10-09T10:00:00Z","by":"obs_0123456789ab","madeBy":{"engine":"claude","model":"m","prompt":"memory-extract.v1","run":"r1"},"observation":"obs_0123456789ac","schemaVersion":1,"validTo":"2026-10-09","why":"A made-up update"}',
    name: "Supersession",
    reject:
      '{"at":"2026-10-09T10:00:00Z","by":"obs_0123456789ab","madeBy":{"engine":"claude","model":"m","prompt":"memory-extract.v1","run":"r1"},"observation":"obs_0123456789ac","schemaVersion":99,"validTo":"2026-10-09","why":"A made-up update","extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"at":"2026-10-09T10:00:00Z","kind":"outdated","observations":["obs_0123456789ab"],"schemaVersion":1}',
    name: "Correction",
    reject:
      '{"at":"2026-10-09T10:00:00Z","kind":"outdated","observations":["obs_0123456789ab"],"schemaVersion":99,"extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"area":null,"at":"2026-10-09T10:00:00Z","confidence":0.5,"evidence":[{"quote":"A made-up quote","unit":"unit_000000000001"}],"id":"inf_avery","madeBy":{"engine":"claude","model":"m","prompt":"memory-extract.v1","run":"r1"},"name":"Avery Example","namesAndHandles":["made-up-handle"],"project":null,"relation":"a made-up relation","schemaVersion":1}',
    name: "InferredPerson",
    reject:
      '{"area":null,"at":"2026-10-09T10:00:00Z","confidence":0.5,"evidence":[{"quote":"A made-up quote","unit":"unit_000000000001"}],"id":"inf_avery","madeBy":{"engine":"claude","model":"m","prompt":"memory-extract.v1","run":"r1"},"name":"Avery Example","namesAndHandles":["made-up-handle"],"project":null,"relation":"a made-up relation","schemaVersion":99,"extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"at":"2026-10-09T10:00:00Z","card":"made-up-card","handles":["made-up-handle"],"name":"Avery Example","schemaVersion":1}',
    name: "ContactPerson",
    reject:
      '{"at":"2026-10-09T10:00:00Z","card":"made-up-card","handles":["made-up-handle"],"name":"Avery Example","schemaVersion":99,"extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"at":"2026-10-09T10:00:00Z","conversation":"made-up-conversation","keep":true,"madeBy":{"engine":"claude","model":"m","prompt":"import-keep.v1","run":"r1"},"schemaVersion":1,"why":"A made-up reason"}',
    name: "Imported",
    reject:
      '{"at":"2026-10-09T10:00:00Z","conversation":"made-up-conversation","keep":true,"madeBy":{"engine":"claude","model":"m","prompt":"import-keep.v1","run":"r1"},"schemaVersion":99,"why":"A made-up reason","extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"at":"2026-10-09T10:00:00Z","counts":"made-up-counts","madeBy":{"engine":"claude","model":"m","prompt":"memory-closeness.v1","run":"r1"},"person":"person:avery","personal":"regular","schemaVersion":1,"service":false,"why":"A made-up reason","work":"acquaintance"}',
    name: "Closeness",
    reject:
      '{"at":"2026-10-09T10:00:00Z","counts":"made-up-counts","madeBy":{"engine":"claude","model":"m","prompt":"memory-closeness.v1","run":"r1"},"person":"person:avery","personal":"regular","schemaVersion":99,"service":false,"why":"A made-up reason","work":"acquaintance","extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"at":"2026-10-09T10:00:00Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"step","owes":"owner","refs":[],"text":"A made-up step"}',
    name: "MatterEvent",
    reject:
      '{"at":"2026-10-09T10:00:00Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"step","owes":"owner","refs":[],"text":"A made-up step","schemaVersion":99,"extra":true}',
    source:
      "5cb86cd05:unchanged v1 stored schema; fields predating optional additions",
  },
  {
    line: '{"agent":"made-up-agent","args":{},"at":"2026-10-09T10:00:00.000Z","tool":"made-up-tool"}',
    name: "Intent",
    reject:
      '{"agent":"made-up-agent","args":{},"at":"not an instant","tool":"made-up-tool","extra":true}',
    source: "5cb86cd05:unchanged outside-records stored schema",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","ref":"person:avery","sample":"made-up-chat"}',
    name: "StyleWant",
    reject:
      '{"at":"not an instant","ref":"person:avery","sample":"made-up-chat","extra":true}',
    source: "5cb86cd05:unchanged outside-records stored schema",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"answered","options":["yes"],"schemaVersion":3,"via":"session"}',
    name: "OwnerRequestLine",
    reject:
      '{"at":"not an instant","id":"dec_0123456789ab","kind":"answered","options":["yes"],"schemaVersion":3,"via":"session","extra":true}',
    source: "5cb86cd05:unchanged outside-records stored schema",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","effect":{"about":"person:kit","kind":"quiet"},"id":"ins_0123456789ab","said":"Keep these made-up words short.","scope":"Kit","text":"Keep it short.","schemaVersion":2}',
    name: "OwnerInstruction",
    reject:
      '{"at":"not an instant","id":"ins_0123456789ab","said":"Keep these made-up words short.","scope":"all","text":"Keep it short.","schemaVersion":2,"extra":true}',
    source:
      "B3 one kind of preference: instructions.jsonl converted once to v2 (owner's yes, 17 Dec 2026)",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","channel":"whatsapp","meaningKey":"0123456789abcdef","ref":"made-up-message","waitId":"asg_0123456789ab"}',
    name: "MeaningHit",
    reject:
      '{"at":"2026-10-09T10:00:00.000Z","channel":"whatsapp","meaningKey":"0123456789abcdef","ref":"made-up-message","waitId":"asg_0123456789ab","text":"made-up words"}',
    source: "b3aa0b0a3:first stored shape of meaning-hits.jsonl",
  },
  {
    line: '{"kind":"set","name":"thread.body.size","previous":"15","value":"17"}',
    name: "DesignRevision",
    reject: '{"kind":"set","previous":"15","value":"17"}',
    source: "5cb86cd05:unchanged outside-records stored schema",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","description":"Keep scheduling replies to Sam short with one concrete time.","id":"lsk_0123456789ab","kind":"learned","madeBy":{"engine":"claude","model":"m","prompt":"memory-learned-skills.v1","run":"r1"},"reason":"Avery shortened multi-option drafts to Sam.","refs":["dec_0123456789ab"],"schemaVersion":1,"text":"Suggest one concrete time in a short reply."}',
    name: "LearnedSkillEvent",
    reject:
      '{"at":"2026-10-09T10:00:00.000Z","description":"Keep scheduling replies to Sam short with one concrete time.","id":"lsk_0123456789ab","kind":"learned","madeBy":{"engine":"claude","model":"m","prompt":"memory-learned-skills.v1","run":"r1"},"reason":"Avery shortened multi-option drafts to Sam.","refs":["dec_0123456789ab"],"schemaVersion":99,"text":"Suggest one concrete time in a short reply.","extra":true}',
    source: "learned-skills-v1:first stored shape of learned-skills.jsonl",
  },
  {
    line: '{"at":"2026-10-09T10:00:00.000Z","kind":"chat","label":"Made-up chat","name":"made-up-plugin"}',
    name: "PluginSource",
    reject:
      '{"at":"2026-10-09T10:00:00.000Z","kind":"chat","label":"Made-up chat","name":"made-up-plugin","extra":true}',
    source: "plugin-sources-v1:first stored shape of plugin-sources.jsonl",
  },
] as const;

// Discriminants and optional-field omissions of the same pre-B-BASE schemas (5cb86cd05).
export const HISTORICAL_DISCRIMINATED_LINES = [
  {
    kind: "wrong",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"wrong","observations":["obs_0123456789ab"]}',
    schema: "Correction",
  },
  {
    kind: "not-important",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"not-important","observations":["obs_0123456789ab"]}',
    schema: "Correction",
  },
  {
    kind: "outdated",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"outdated","observations":["obs_0123456789ab"]}',
    schema: "Correction",
  },
  {
    kind: "keep-mine",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"keep-mine","page":"person:avery","section":"now","text":"A made-up line."}',
    schema: "Correction",
  },
  {
    kind: "this-is",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"this-is","nameOrHandle":"Avery","person":"person:avery"}',
    schema: "Correction",
  },
  {
    kind: "not-this-person",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"not-this-person","nameOrHandle":"Avery","person":"person:avery"}',
    schema: "Correction",
  },
  {
    kind: "same-person",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"same-person","from":"person:avery","to":"person:rowan"}',
    schema: "Correction",
  },
  {
    kind: "reread",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"reread","units":["unit_000000000001"]}',
    schema: "Correction",
  },
  {
    kind: "observations-restored",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"observations-restored","observations":["obs_0123456789ab"]}',
    schema: "Correction",
  },
  {
    kind: "matter-direction",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"matter-direction","goal":"A made-up goal.","steps":["mev_0123456789ac"]}',
    schema: "Correction",
  },
  {
    kind: "matter-important",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"matter-important","important":true,"steps":["mev_0123456789ac"]}',
    schema: "Correction",
  },
  {
    kind: "owner-request-dismissed",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"owner-request-dismissed","ref":"made-up-ref"}',
    schema: "Correction",
  },
  {
    kind: "deferred",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"deferred","ref":"made-up-ref","until":"2026-10-10T10:00:00.000Z"}',
    schema: "Correction",
  },
  {
    kind: "step-not-yet",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"step-not-yet","ref":"move:matter_0123456789ab/obs_0123456789ab","matter":"matter_0123456789ab","step":"obs_0123456789ab","until":"2026-10-10T10:00:00.000Z"}',
    schema: "Correction",
  },
  {
    kind: "matter-reopened",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"matter-reopened","steps":["mev_0123456789ac"]}',
    schema: "Correction",
  },
  {
    kind: "move-ended",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"move-ended","items":[],"matter":"matter_0123456789ab","ref":"move:made-up","steps":["mev_0123456789ac"],"title":"A made-up step."}',
    schema: "Correction",
  },
  {
    kind: "not-at-organization",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"not-at-organization","organization":"person:orchard","person":"person:avery"}',
    schema: "Correction",
  },
  {
    kind: "closeness",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"closeness","person":"person:avery","personal":"regular"}',
    schema: "Correction",
  },
  {
    kind: "deleted",
    line: '{"at":"2026-10-09T10:00:00.000Z","schemaVersion":1,"kind":"deleted","said":"made-up digest","refs":["unit_000000000001"],"withSources":false}',
    schema: "Correction",
  },
  {
    kind: "opened",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"opened","goal":"A made-up goal.","origin":"ask","primary":{"at":"2026-10-09T10:00:00.000Z","ref":"msg:whatsapp|made-up"}}',
    schema: "MatterEvent",
  },
  {
    kind: "step",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"step","owes":"owner","text":"A made-up step."}',
    schema: "MatterEvent",
  },
  {
    kind: "revised",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"revised","refs":[{"at":"2026-10-09T10:00:00.000Z","ref":"msg:whatsapp|made-up"}]}',
    schema: "MatterEvent",
  },
  {
    kind: "step_ended",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"step_ended","ending":"done","step":"mev_0123456789ac"}',
    schema: "MatterEvent",
  },
  {
    kind: "step_reopened",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"step_reopened","step":"mev_0123456789ac"}',
    schema: "MatterEvent",
  },
  {
    kind: "watch",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"watch","watch":null}',
    schema: "MatterEvent",
  },
  {
    kind: "closing",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"closing"}',
    schema: "MatterEvent",
  },
  {
    kind: "closed",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"closed","ending":"done"}',
    schema: "MatterEvent",
  },
  {
    kind: "reopened",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"reopened"}',
    schema: "MatterEvent",
  },
  {
    kind: "control",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"control","action":"take"}',
    schema: "MatterEvent",
  },
  {
    kind: "merged_into",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"merged_into","into":"matter_0123456789ac"}',
    schema: "MatterEvent",
  },
  {
    kind: "split",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ab","matterId":"matter_0123456789ab","kind":"split","into":["matter_0123456789ac"]}',
    schema: "MatterEvent",
  },
  {
    kind: "owner_note",
    line: '{"at":"2026-10-09T10:00:00.000Z","by":"owner","id":"mev_0123456789ac","matterId":"matter_0123456789ab","kind":"owner_note","text":"Keep Friday morning open."}',
    schema: "MatterEvent",
  },
  {
    kind: "asked",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"asked","schemaVersion":3,"asker":"made-up-agent","deadline":"2026-10-10T10:00:00.000Z","question":"Which day?","title":"Pick a day","options":[{"id":"a","label":"Monday"},{"id":"b","label":"Tuesday"}]}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "answered",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"answered","schemaVersion":3,"options":["a"],"via":"session"}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "withdrawn",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"withdrawn","schemaVersion":3,"why":"Made-up change."}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "kept",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"kept","schemaVersion":3,"why":"Made-up unchanged draft."}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "sent",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"sent","schemaVersion":3,"eventId":"made-up-message"}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "send-failed",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"send-failed","schemaVersion":3,"error":"made-up error"}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "send-scheduled",
    line: '{"at":"2026-10-09T10:00:00.000Z","draftVersion":"0123456789abcdef","id":"dec_0123456789ab","kind":"send-scheduled","option":"send","schemaVersion":3,"sendAt":"2026-10-10T09:00:00.000Z","via":"connector"}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "send-unscheduled",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"send-unscheduled","schemaVersion":3}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "send-started",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"send-started","schemaVersion":3}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "ended",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"ended","schemaVersion":3}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "purchase-handed",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"web_0123456789abcdef","kind":"purchase-handed","schemaVersion":3,"attempt":{"kind":"hand","assignment":"asg_test","browser":"web_0123456789abcdef","seller":"shop.example"}}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "purchase-result",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"purchase-result","schemaVersion":3,"outcome":"unknown"}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "ran",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"ran","schemaVersion":3,"exitCode":0,"lastLine":"Done.","output":"Done.","result":"done"}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "added",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"added","schemaVersion":3}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "done-seen",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"done-seen","schemaVersion":3,"state":"not_found"}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "delivered",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"delivered","schemaVersion":3,"verdict":"deliver"}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "answer-withdrawn",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"answer-withdrawn","schemaVersion":3}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "parts-deleted",
    line: '{"at":"2026-10-09T10:00:00.000Z","deleted":["whatsapp:155/2"],"id":"dec_0123456789ab","kind":"parts-deleted","schemaVersion":3}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "rated",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"rated","schemaVersion":3,"mark":"good"}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "revision-asked",
    line: '{"at":"2026-10-09T10:00:00.000Z","id":"dec_0123456789ab","kind":"revision-asked","schemaVersion":3,"words":"Made-up revision words."}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "revision-stopped",
    line: '{"at":"2026-10-09T10:01:00.000Z","id":"dec_0123456789ab","kind":"revision-stopped","schemaVersion":3}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "draft-edited",
    line: '{"at":"2026-10-09T10:00:00.000Z","bubblesByOwner":[0],"draft":{"channel":"whatsapp","text":"Made-up words of his own.","to":"Made-up Friend"},"id":"dec_0123456789ab","kind":"draft-edited","schemaVersion":3}',
    schema: "OwnerRequestLine",
  },
  {
    kind: "runtime-approval-continued",
    line: '{"at":"2026-10-09T10:02:00.000Z","id":"dec_0123456789ab","kind":"runtime-approval-continued","schemaVersion":3}',
    schema: "OwnerRequestLine",
  },
] as const;

export const HISTORICAL_TOLD_LIFE =
  '{"at":"2026-10-09T10:00:00.000Z","said":"A made-up day in the orchard.","schemaVersion":1}';

// Retired-but-readable variants, pinned separately so root coverage cannot hide their removal.
export const HISTORICAL_RETIRED_LINES = [
  {
    id: "read-conflict",
    line: '{"at":"2026-10-09T10:00:00.000Z","madeBy":{"engine":"claude","model":"m","prompt":"retired.v1","run":"r1"},"messages":["mail|made-up-1"],"promptDigest":"0123456789abcdef","schemaVersion":1,"starts":[0],"read":"conflict","reply":{"exchanges":[]}}',
    name: "ModelAnalysisResult",
  },
  {
    id: "read-connection",
    line: '{"at":"2026-10-09T10:00:00.000Z","madeBy":{"engine":"claude","model":"m","prompt":"retired.v1","run":"r1"},"messages":["mail|made-up-1"],"promptDigest":"0123456789abcdef","schemaVersion":1,"starts":[0],"read":"connection","reply":{"exchanges":[]}}',
    name: "ModelAnalysisResult",
  },
  {
    id: "read-arrival-trigger-v2",
    line: '{"at":"2026-10-09T10:00:00.000Z","madeBy":{"model":"apple-on-device","os":"made-up-os","prompt":"trigger.v2","run":"r1"},"messages":["mail|made-up-1"],"promptDigest":"0123456789abcdef","schemaVersion":1,"starts":[0],"read":"arrival_trigger","unit":"unit_000000000001","reply":{"author":"person","quote":"Please call tomorrow"}}',
    name: "ModelAnalysisResult",
  },
  {
    id: "read-arrival-confirm-v1",
    line: '{"at":"2026-10-09T10:00:00.000Z","madeBy":{"engine":"claude","model":"m","prompt":"retired.v1","run":"r1"},"messages":["mail|made-up-1"],"promptDigest":"0123456789abcdef","schemaVersion":1,"starts":[0],"read":"arrival_confirm","unit":"unit_000000000001","people":[],"reply":{"isActionable":false}}',
    name: "ModelAnalysisResult",
  },
  {
    id: "ledger-auto_add",
    line: '{"schemaVersion":1,"id":"entry_0123456789ab","at":"2026-10-09T10:00:00.000Z","kind":"auto_add","via":"session","why":"a made-up historical request","after":{"on":true},"target":"agent","result":"ok"}',
    name: "LedgerEntry",
  },
  {
    id: "ledger-instinct",
    line: '{"schemaVersion":1,"id":"entry_0123456789ab","at":"2026-10-09T10:00:00.000Z","kind":"instinct","via":"session","why":"a made-up historical request","after":{"subject":"made-up update"},"target":"mailto:fake@example.invalid","result":"ok"}',
    name: "LedgerEntry",
  },
  {
    id: "label-before-version",
    line: '{"unitId":"unit_000000000001","important":true}',
    name: "MemoryLabel",
  },
] as const;
