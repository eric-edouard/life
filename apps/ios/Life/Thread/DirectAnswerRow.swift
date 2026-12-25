import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// An answer Life gave someone's Life by itself, as one quiet line of the thread: it opens in place to what was asked and
/// what Life said.
struct DirectAnswerRow: View {
    let answer: DirectAnswer
    let at: Date
    @Environment(LifeSettingsActions.self) private var actions: LifeSettingsActions?
    @Environment(ReadStore<ConnectedLives>.self) private var lives: ReadStore<ConnectedLives>?
    @Environment(PartyBook.self) private var parties: PartyBook?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var isOpen = false

    private static let closedAngle = 90.0
    private static let openAngle = 180.0

    var body: some View {
        let life =
            answer.peerId.flatMap { lives?.value?[$0] }
            ?? (answer.peerId == nil ? lives?.value?.peers.first { $0.name == answer.name } : nil)
        let shownName = life?.name ?? answer.name
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            Button {
                Motion.animate { isOpen.toggle() }
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    LifeFace(
                        name: shownName, person: life?.personRef.flatMap { parties?.byRef[$0] },
                        size: Metrics.Settings.lifeLineFace)
                    Text("Answered \(shownName)’s Life").font(.lineStrong).multilineTextAlignment(.leading)
                    Glyph(.fold, size: 14)
                        .rotationEffect(.degrees(isOpen ? Self.openAngle : Self.closedAngle))
                        .accessibilityHidden(true)
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Palette.muted)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(isOpen ? UICopy.expanded : UICopy.collapsed)
            if isOpen {
                opened(life, shownName: shownName)
                    .padding(.leading, Metrics.Settings.lifeLineFace + Metrics.Spacing.m)
                    .padding(.bottom, Metrics.Spacing.s)
                    .appears(Motion.fade)
            }
        }
        .task { if lives?.value == nil { await actions?.refreshConnectedLives() } }
    }

    private func opened(_ life: ConnectedLife?, shownName: String) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let asked = answer.asked {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text("“\(asked)”").font(.threadSecondary).foregroundStyle(Palette.muted)
                    Text("\(shownName)’s Life, \(SaidWords.time(at))").font(.threadCaption)
                        .foregroundStyle(Palette.muted)
                }
            }
            Text(answer.replied).font(.threadSecondary).foregroundStyle(Palette.fg)
            if let life, let door {
                QuietChip("Shared too much?") { door.openSettings(.privacy(.connectedLife(life.id)), zoom: .system) }
            }
        }
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

#if DEBUG
    #Preview("Answered directly") {
        PrivacyPreview {
            let answer = DirectAnswer(
                ThreadWireEntry.PeerDirect(
                    peerId: "peer_preview",
                    peerName: "Maya",
                    asked: "When do you land on Sunday?",
                    replied: "At 18:40, terminal 2."
                )
            )
            DirectAnswerRow(answer: answer, at: .now).padding(Metrics.gutter)
        }
    }
#endif
