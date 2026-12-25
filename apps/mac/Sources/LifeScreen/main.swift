import AppKit
import CoreGraphics

// life-screen: his computer's screen on his phone, and his hands on it (plan/2026-12-22-computer-reaches-you.md, C1). Run
// by Life's server, a child of Life.app, so Screen Recording and Accessibility are Life.app's grants, only while his
// phone watches: `stream` writes frames (`ScreenFrame`) to stdout and reads lines (`ScreenLine`) from stdin until either
// ends. `release` lets go of a mouse button or modifier a killed one left down. `words` (C5, `WordsReader`) runs only while he lets Life
// remember his screen: it writes the front window's words to stdout for the server to keep. `still` (`Still`) is one small
// picture for the phone's Settings > Computer. It stores and logs nothing.

switch CommandLine.arguments.dropFirst().first {
case "stream":
    // A phone or server gone reads as a failed write, never as a signal that would skip letting go.
    signal(SIGPIPE, SIG_IGN)
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let view = ScreenView()
    view.start()
    app.run()
case "words":
    signal(SIGPIPE, SIG_IGN)
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let reader = WordsReader(excluding: Array(CommandLine.arguments.dropFirst(2)))
    reader.start()
    app.run()
case "still":
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    Task { await Still.write() }
    app.run()
case "release":
    Hands.letGoOfWhatIsLeftDown()
case "clipboard-read":
    do {
        let data = try JSONEncoder().encode(Clipboard.read())
        FileHandle.standardOutput.write(data)
    } catch {
        exit(1)
    }
case "clipboard-write":
    exit(Clipboard.writeFromStdin())
default:
    FileHandle.standardError.write(
        Data("usage: life-screen stream|still|words|release|clipboard-read|clipboard-write\n".utf8))
    exit(1)
}
