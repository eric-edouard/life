import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// Compact inline preview for a non-matter, non-person, non-ask `life:` link.
struct LinkUnfold: View {
    let ref: String
    /// Propagated from the enclosing consumer (`AnswerView.allowsVisual`); defaults `false` in fallback-only surfaces.
    var allowsVisual = false
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<LifeLinkRead>.self) private var links

    private var read: ReadState<LifeLinkRead> { links[ref] }

    private var isFailed: Bool {
        if case .failed = read.phase { return true }
        return false
    }

    var body: some View {
        Group {
            if let value = LifeLinkRead.shownValue(read.value, isFailed: isFailed, ref: ref) {
                FetchedLinkBody(read: value, ref: ref, allowsVisual: allowsVisual)
                    .transition(Motion.replaces)
            } else if read.phase == .unreachable {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(
                        life.isUnknownPhone
                            ? "Your computer doesn’t know this \(DestinationCopy.phone) right now. It’ll open once your computer knows it again."
                            : GlanceCopy.canTReachYourComputer
                    )
                    .font(.body15)
                    .foregroundStyle(Palette.muted)
                    Button(PhoneCopy.tryAgain) { reload() }
                        .buttonStyle(.pill(.quiet))
                }
            } else if case .failed(let message) = read.phase {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(message)
                        .font(.body15)
                        .foregroundStyle(Palette.muted)
                    Button(PhoneCopy.tryAgain) { reload() }
                        .buttonStyle(.pill(.quiet))
                }
            } else {
                PageLoading()
            }
        }
        .task(id: ref) {
            await load()
        }
        .onChange(of: life.isOutOfReach) { wasOut, isOut in
            if wasOut && !isOut && read.isUnreachable {
                reload()
            }
        }
    }

    private func load() async {
        await life.fetch(ref)
    }
    private func reload() { Task { await load() } }

}
