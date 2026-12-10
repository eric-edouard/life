import LifeReadState
import LifeWire
import ContextMarkdown
import LifeUI
import SwiftUI

struct LinkUnfold: View {
    let ref: String
    @Environment(LifeStore.self) private var life

    private var read: ReadState<LifeLinkRead> { life.links[ref] ?? ReadState() }

    var body: some View {
        Group {
            if let value = read.value {
                FetchedLinkBody(read: value)
            } else if read.phase == .unreachable {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(GlanceCopy.canTReachYourComputer)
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
                Spinner().frame(maxWidth: .infinity)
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
