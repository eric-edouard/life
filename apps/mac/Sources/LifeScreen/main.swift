import AppKit
import CoreGraphics

// life-screen: his computer's screen on his phone, and his hands on it (plan/2026-12-22-computer-reaches-you.md, C1). Run
// by Life's server, a child of Life.app, so Screen Recording and Accessibility are Life.app's grants, only while his
// phone watches: `stream` writes frames (`ScreenFrame`) to stdout and reads lines (`ScreenLine`) from stdin until either
// ends. `release` lets go of a mouse button a killed one left down. It keeps and prints nothing of what is on the screen.

switch CommandLine.arguments.dropFirst().first {
case "stream":
    // A phone or server gone reads as a failed write, never as a signal that would skip letting go.
    signal(SIGPIPE, SIG_IGN)
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let view = ScreenView()
    view.start()
    app.run()
case "release":
    Hands.letGoOfButtonsLeftDown()
default:
    FileHandle.standardError.write(Data("usage: life-screen stream|release\n".utf8))
    exit(1)
}
