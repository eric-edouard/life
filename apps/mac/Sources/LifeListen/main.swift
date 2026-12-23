import Foundation

// life-listen: his calls on this computer, both sides, for Life's memory (plan/2026-12-22-computer-reaches-you.md,
// "Sound"). Life's server runs it (`host/processes/call-sound.ts`), a child of Life.app, so Microphone and Screen
// Recording are Life.app's grants, only while he has turned listening on. It captures only while another app uses the
// microphone and the speakers at once, and writes sound alone (`ListenFrame`) to stdout, never to a file or the network.
// It leaves when its input ends.

signal(SIGPIPE, SIG_IGN)
let listener = Listener()
// Called on a queue of its own, so never the main actor's, whatever the SDK says of the property.
FileHandle.standardInput.readabilityHandler = { @Sendable input in
    guard input.availableData.isEmpty else { return }
    input.readabilityHandler = nil
    Task { @MainActor in await listener.leave() }
}
Task { await listener.run() }
RunLoop.main.run()
