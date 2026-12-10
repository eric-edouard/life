import CaptureTypes
import Capture
import Incidents
import Library
import LifeUI
import OwnerSettings
import PendantProtocol
import ServerAPI
import SourceStore
import SwiftUI
import Timeline
import Upload

/// The Pendant, full screen: what state it is in, what to do about it, its facts, and what is not on the Mac yet. Reads the
/// stores; `PendantScreen` draws plain values so previews can show every state.
struct PendantView: View {
    @Environment(CaptureStore.self) private var capture
    @Environment(SyncStore.self) private var sync
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        PendantScreen(
            capture: CaptureFacts(capture, macDictatingSince: sync.macDictatingSince, uploads: sync.uploads),
            actions: PendantActions(capture: capture, sync: sync)
        )
        // On screen in the foreground: keep "Recording." backed by current evidence. A status every
        // few seconds, never a control write; stops when the screen or the app goes away.
        .task(id: scenePhase == .active && capture.availability == .running) {
            guard scenePhase == .active else { return }
            await capture.watchLive()
        }
        .notesOpening(.pendant)
    }
}

extension PendantReading.State {
    /// The big word: a state, said as a sentence.
    var word: String {
        switch self {
        case .recording: GlanceCopy.recordingLabel
        case .notRecording: "Not recording."
        case .outOfRange: "Out of range."
        case .notConnected: "Not connected."
        case .full: "Full."
        case .noPendant: "No pendant."
        case .checking: "Checking."
        }
    }
}

extension DeviceKind {
    var modelName: String {
        switch self {
        case .limitless: "Limitless Pendant"
        case .omi: "Omi"
        }
    }
}

extension Fact {
    var isCurrent: Bool { if case .current = self { true } else { false } }
}
