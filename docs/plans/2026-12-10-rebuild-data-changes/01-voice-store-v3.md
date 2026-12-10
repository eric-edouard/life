# Correction: Life's derived voice store is version 3

`00-initial.md` says `derived/watch/voice.sqlite` is version 1. It is version 3 (`STORE_VERSION`,
`apps/server/src/sources/voice-server/voice-store.ts:18`, #2958, which added no line here). On its first writable
open the opener drops `chapters`, `jobs` and the feed tables, keeps `marks`, stages `turns.seen_at` in
`refold_turn_seen`, resets the cursor and refolds the feed from the voice server. Map: back up first; a store
already at 3 is accepted as is; every stored turn's `seen_at` must survive the refold.
