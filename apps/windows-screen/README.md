# life-screen and life-listen on Windows

The PC's screen on its owner's paired iPhone, and their hands on it: Windows' half of
[See my computer](../../docs/use/computer-screen.md); and the front window's words, for Remembers your screen. It speaks the Mac helper's frames and input lines
(`apps/mac/Sources/ScreenRules`), which `apps/server/src/host/http/computer-screen.ts` runs and reads.

- `life-screen stream`: frames on stdout, lines on stdin, until either ends. Every end lets go of every button and key.
- `life-screen release`: lets go of what a killed view left down. The host runs it after a view that did not leave well, and
  the supervisor after it stops the gateway and when it starts: stopped with the gateway, a view lets go of nothing itself.
  Exit 1 is Windows' refusal.
- `life-screen lock`: `true`, `false`, or `null` when Windows does not say.
- `life-screen words <apps left out>`: the Mac's JSON lines on stdout (`{"state":…}`, or a window's app, title and lines), until
  its input ends. `no-language` is Windows' own: no text recognition is installed for the PC's languages; so is `stuck`: a look took far too long, and it left for the host to
  start it again. `watching` is said once a first look ended. Exit 1 is a failure of Windows'.

Two additions to the Mac's frames: the screen says `"system":"windows"`, and kind 6 (`{"isOutOfReach":true}`) says that what
is in front runs above Life's own level, where Windows drops its input.

`rules.rs` is everything apart from Windows, and its tests. `capture.rs` is Windows.Graphics.Capture, `fitter.rs` the card's
video processor, `encoder.rs` Media Foundation's HEVC (the graphics card's encoder, else one installed in software),
`hands.rs` `SendInput`, `pc.rs` the lock and the displays, `sign.rs` the icon with Stop, `view.rs` the one loop over them. `words.rs` is `words`, `reader.rs` Windows' text recognition. A
PC without a graphics card or without an HEVC encoder ends as `unsupported`.

`life-listen` (`src/listen`) hears the owner's calls for `life call-sound`, only while Listens to calls is on, in the Mac
helper's frames (`apps/mac/Sources/ListenRules`), until its input ends. `rules.rs` is everything apart from Windows: when it
is a call, the two sides as one track, its Opus pages. `sound.rs` is WASAPI: which app has sound running where, the
microphone, and what the speakers play. `listener.rs` is the one loop over them.

- It opens the microphone the call's app opened last and every speakers that app plays on, by their ids, never Windows'
  defaults: a browser plays a call and its music from one process.
- A device that brings nothing for 3 s is opened again and said: `no-microphone`, or `no-speakers`, which the Mac never says.
- A microphone that brings only exact zeros for 30 s, muted or blocked, is `no-microphone` too. The other side is still kept.
- `listening` is said once both sides were heard, never on opening: it is what clears a trouble in `call-sound.ts`.
- A sleep or a clock set starts the capture again, since pages are placed from its start.

It builds on Windows alone, with the pinned toolchain and `Cargo.lock`. `scripts/packaging/windows.ts` puts both beside
`life.exe`. The desktop tests need an unlocked desktop; hosted runners have no graphics card, so there they run the same path
on Windows' own renderer and H.264 encoder, the picture made NV12 in memory (`fitter_for_tests.rs`):

```
cargo test
cargo test --features h264-for-tests -- --test-threads=1
```
