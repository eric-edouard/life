import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// Verb row for unnamed voices in the chat thread (`Start` pill, cream title, muted detail).
/// Tapping opens the voices page on its list (`VoicesFullScreenContent` inside `CardFullScreenView`).
struct VoicesRow: View {
    /// True when this is the turn's only open request (draws its `Start` pill in cream/primary).
    var isSoloOpen = false
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.isInThread) private var isInThread
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    @State private var zoomScope = UUID()

    private var asks: [RequestThreadItem] { cards.voiceAsks }

    var body: some View {
        if !asks.isEmpty {
            Button {
                door?.open(.ask(.voices()), zoom: .from(zoomID(zoomScope)))
            } label: {
                HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                    ItemDisc(face: .mark(.wave), bare: faceSize)
                        .frame(width: faceSize + 2)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(PhoneCopy.nameVoices(asks.count))
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                            .accessibleLineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                        Text("Heard in your recordings")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .accessibleLineLimit(1)
                        if dynamicTypeSize.isAccessibilitySize {
                            ThreadRequestVerbPill(verb: .start, isPrimary: isSoloOpen)
                                .padding(.top, Metrics.Spacing.xs)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if !dynamicTypeSize.isAccessibilitySize {
                        ThreadRequestVerbPill(verb: .start, isPrimary: isSoloOpen)
                    }
                }
                .padding(.vertical, isInThread ? Metrics.Spacing.content : Metrics.Spacing.xs)
                .padding(.horizontal, isInThread ? Metrics.Spacing.l : 0)
                .frame(minHeight: Metrics.tapTarget)
                .threadRequestCard(isInThread)
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.97))
            .identified(AID.voicesRow)
            .pageZoomSource(zoomID(zoomScope))
        }
    }
}
