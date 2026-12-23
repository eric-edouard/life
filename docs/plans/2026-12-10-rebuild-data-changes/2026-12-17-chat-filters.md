# Chat filters

`chat-marks.json` (state, not memory) loses the optional `archiveKinds` and gains the optional `filters` (his chat filters, in
his words; absent: the default). His live file held no `archiveKinds` on 17 Dec 2026, so there was no conversion; since
23 Dec 2026 Life's start converts one written by v0.9 or v0.10 (`convertChatMarks`): "Archive automatically" for businesses
becomes a filter in words beside the default one, every mark is kept, and a copy stays beside the file. A chat's
`archived` stays `true` or `false` (`false`: he unarchived it, which beats every filter).
A new rebuildable file, `chat-filter-readings.json`, holds what a model made of each chat. `owner-changes.jsonl` lines may carry
`from: "filter"`.
