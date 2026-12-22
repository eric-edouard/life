# Share anything to Life [PLANNED]

Created: 2026-12-22
Branch: ios/life-in-share-sheet

Goal (the owner, 22 Dec 2026): Life is in iOS's share sheet. He shares a picture, a document or anything like that, Life
opens, and it is in the composer, ready to go. Nothing is sent until he taps Send.

## What iOS allows

Apple documents `NSExtensionContext.open` for Today and iMessage extensions only. Reports for share extensions on iOS 26
and 27 conflict. The known workarounds walk the responder chain; they are unsupported and have been refused in review.
So opening Life is tried with the documented call and never relied on.

## Shape

1. A share extension, `LifeShare` (`<app id>.share`), taking images, movies, files, one web link and text, up to 10
   items. It shows Life's mark and what it is doing, nothing to fill in.
2. It copies each item as a file into the app group, in a folder it renames into place once whole (`SharedInbox`, in
   `Shared/`). Files are copied, never read into memory: iOS stops an extension at about 120 MB. A link or text is kept as
   words. An item it cannot read is named on its sheet.
3. It calls `open(life://open?screen=thread)`. If iOS opens Life, done. If not, the sheet says "Added to Life. Open Life
   to send it." and closes on his tap.
4. Life takes the folder when it comes to the front and is paired: it goes to the main chat, puts the files in its tray
   and the words after any he already typed. His draft and picks stay. Pictures go through `AskAttachment.photo`, as
   picked ones do; files over 25 MB say so on their tile, as today. A folder is deleted once taken, so none lands twice.
5. Unpaired, or a card or draft edit open: the folder waits, or the chat comes forward first; words never land in
   another field.

No network, Keychain or pairing in the extension. What leaves the phone does not change: a picked file already uploads to
his own computer when it reaches the tray.

## Also reached

`project.yml` and the generated plist and entitlements, `otaTargetsOf` (its test lists every bundle), the archive's
signing profiles for the new app id, `docs/product.md`, `apps/ios/AGENTS.md`, `SECURITY.md` if its list of what
is stored on the phone needs it.

## Checks

- Kit or Shared tests on `SharedInbox`: a half-written folder is never taken; one share is taken once; two shares in a
  row both arrive; an unreadable or oversized item; names with slashes or the same name twice.
- An end-to-end flow: a prepared folder, launch, the tile is in the composer, no `ask_life` call.
- Simulator, from Photos, Files and Safari: whether `open` works on iOS 26.5 and 27.2, app closed and app running. Then
  his iPhone, before the wording of step 3 is final.
