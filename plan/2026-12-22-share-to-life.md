# Share anything to Life [AGREED]

Created: 2026-12-22
Branch: ios/life-in-share-sheet

Goal (the owner, 22 Dec 2026): Life is in iOS's share sheet. He shares a picture, a document or anything like that, Life
opens, and it is in the composer, ready to go. Nothing is sent until he taps Send.

## What iOS allows

Apple documents `NSExtensionContext.open` for Today and iMessage extensions only. Reports for share extensions on iOS 26
and 27 conflict. The known workarounds walk the responder chain; they are unsupported and have been refused in review.
So opening Life is tried with the documented call and never relied on.

## Shape

1. A share extension, `LifeShare` (`<app id>.share`), up to 10 items. It shows Life's mark and what it is doing, nothing
   to fill in. Each item is taken as the first of these it offers: picture, movie, file, web link, text. So a Live Photo
   is a picture, and a Safari page is one link. Folders are refused by name.
2. It copies each item as a file into the app group, in a folder renamed into place once whole (`SharedInbox`, in
   `Shared/`). Copied, never read into memory. The size is read first: any file but a picture over 25 MB is refused on
   the sheet, uncopied. An iCloud file downloads first, with a Cancel; one that fails is named.
3. It calls `open(life://open?screen=share)`. If iOS opens Life, done. If not, the sheet says "Added to Life. Open Life
   to send it." and closes on his tap. If that is what his iPhone does, he is told: it is less than he asked for.
4. The link is its own, never `screen=thread`, which would pop a page with a draft edit on it. Life in front with a
   share waiting, by that link or by hand, goes to the main chat only when no draft edit is open and no name is being
   typed; else the share waits for that to close.
5. The main chat's `AskField` takes it, nobody else, from a task keyed on: Life in front, `door.isTopLayer(nil, in:
   .life)` (passed in: the field's own `isTopLayer` is always true there), the thread owns the field, no draft edit. The
   task starts after the owner's change has settled, so its clearing of the tray never takes the share. It uses the
   field's own `add`, so upload, pairing and the 10-item limit are a picked file's. Words go after any he typed.
6. One take at a time. `add` says whether it took the items; the folder is deleted only then. If they do not all fit
   beside what is there, the share waits until he sends or removes some, and a toast says so. A folder with nothing
   readable is dropped with a toast, so it never blocks the next.
7. Pictures are decoded at 3072 px from the file (`ImageDecoding`), never whole, and go as a JPEG like picked ones.
   Half-written folders older than a day are removed on the next take.

Out: "Open in" document types (Life would show twice), a preview or a text box in the extension, any network, Keychain
or pairing there. What leaves the phone does not change: a file uploads to his own computer once in the tray, as today.

## Signing

`otaTargetsOf` and its test gain the new id. The App Store Connect API cannot bind the app group to it; Xcode's
`-allowProvisioningUpdates` can, as the USB and TestFlight builds already use. So the first signed build of this is one of
those, before any over-the-air one. Only if Xcode refuses does the owner have a step.

## Also reached

`project.yml` with the generated plist and entitlements, the privacy manifest, `scripts/gates/ui-copy.test.ts`'s phone
folders, `docs/product.md`, `apps/ios/AGENTS.md`, and `SECURITY.md` if its list of what the phone stores needs it.

## Checks

- Tests on `SharedInbox`: a half-written folder is never taken; one share is taken once; two shares in a row both arrive;
  a tray with no room leaves the share whole; an unreadable or oversized item; names with slashes, the same name twice.
- End-to-end flows: a prepared folder, then launch; the tile is in the composer, uploaded, no `ask_life` call. The same
  with a card open, and with a draft edit open.
- Simulator, from Photos, Files and Safari: whether `open` works on iOS 26.5 and 27.2, app closed and app running. Then
  his iPhone, before the wording of step 3 is final.
