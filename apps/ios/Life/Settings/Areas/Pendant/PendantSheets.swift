import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// The sheets over the Pendant's pages.
enum PendantSheet {
    /// A full pendant, until it has room again.
    case sync
    case speakerNames, customWords
    /// The key of one voice he talks with live.
    case liveVoiceKey(LiveVoiceProvider)
    /// One sample of his voice. `known`: what his computer said of his voice; `saved` gets what it says next.
    case recordVoice(known: OwnerVoiceStatus?, saved: (OwnerVoiceStatus) -> Void)
}

struct PendantSheetView: View {
    let sheet: PendantSheet
    let close: () -> Void

    var body: some View {
        switch sheet {
        case .sync: PendantSyncSheet(close: close)
        case .speakerNames: SpeakerNamesSheet(close: close)
        case .customWords: CustomWordsSheet(close: close)
        case .liveVoiceKey(let provider): LiveVoiceKeySheet(provider: provider, close: close)
        case .recordVoice(let known, let saved): RecordVoiceSheet(known: known, saved: saved, close: close)
        }
    }
}
