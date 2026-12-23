import LifeReadState
import LifeUI
import SwiftUI

/// Always-visible local Hey Life readiness card (`read_hey_life_readiness` + phone/host state, no model).
///
/// Ready collapses to one line (`"✓ Hey Life is ready"`). Not ready shows only the first current blocker,
/// with an action where the owner can help. Hidden automatically when `HeyLifeReadinessModel` is `nil` (older hosts).
struct HeyLifeReadinessCard: View {
    let model: HeyLifeReadinessModel
    var isActionBusy = false
    var onAction: ((HeyLifeReadinessModel.Blocker) -> Void)?
    @Environment(\.pageID) private var pageID: UUID?

    var body: some View {
        Group {
            if let blocker = model.blocker {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                        Glyph(.alert, size: Metrics.Spacing.l)
                            .foregroundStyle(Palette.flag)
                            .accessibilityHidden(true)
                        Text(blocker.message)
                            .font(.body15)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("heyLife.readiness.blocker")
                    }
                    if let actionTitle = blocker.actionTitle {
                        Button(actionTitle) { onAction?(blocker) }
                            .buttonStyle(.pill(.filled, size: .compact, isBusy: isActionBusy, isCompactWidth: true))
                            .pageZoomSource(Self.zoomID(pageID))
                            .accessibilityIdentifier("heyLife.readiness.action")
                    }
                }
                .box()
            } else {
                HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                    Glyph(.tick, size: Metrics.Spacing.l)
                        .foregroundStyle(Palette.ok)
                        .accessibilityHidden(true)
                    Text(HeyLifeReadinessModel.readyHeadline)
                        .font(.bodyStrong)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("heyLife.readiness.headline")
                }
                .box()
            }
        }
        .accessibilityIdentifier("heyLife.readiness.card")
    }

    /// The action's button, on its page.
    internal static func zoomID(_ page: UUID?) -> String { "heyLife.readiness.\(page?.uuidString ?? "")" }
}
