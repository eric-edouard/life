import LifeThreadState
import LifeUI
import SwiftUI

/// A single, quiet line. An interrupted connection never animates as ongoing work.
struct StepsLine: View {
    var verb: String?
    var what = ""
    var stage = LiveAnswer.Stage.thinking

    private var line: String {
        switch stage {
        case .sending: UICopy.sending
        case .reconnecting: "Reconnecting…"
        case .offline: PhoneCopy.offline
        case .received: UICopy.received
        case .queued: UICopy.queuedAsk
        case .thinking: verb.map { what.isEmpty ? $0 : "\($0) \(what)" } ?? UICopy.thinking
        }
    }

    var body: some View {
        Group {
            if stage == .thinking {
                ShimmerText(text: Text(line), duration: Motion.askShimmer)
            } else {
                Text(line).foregroundStyle(Palette.muted)
            }
        }
        .font(.line)
        .fixedSize(horizontal: false, vertical: true)
        .contentTransition(.opacity)
        .motion(Motion.standard, value: line)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
