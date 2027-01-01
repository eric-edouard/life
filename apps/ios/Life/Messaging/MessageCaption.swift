import LifeUI
import LifeWire
import SwiftUI

/// The quiet words under a message: "Edited" (a tap lists its versions) and, under his newest alone, how far it went
/// (the owner, 23 Dec 2026: nothing but the message in its bubble; as Instagram and iMessage do). Nothing to say, no
/// room taken.
struct MessageCaption: View {
    /// "Sending…", "Sent", "Delivered", "Read".
    var status: String?
    var openVersions: (() -> Void)?
    let isMine: Bool
    /// Its word fades where it stands, and its room stays.
    var isOutOfSight = false

    static func status(_ delivery: ChatMessage.Delivery) -> String? {
        switch delivery {
        case .sent: GlanceCopy.sent
        case .delivered: PhoneCopy.delivered
        case .read: GlanceCopy.read
        case .unknown: nil
        }
    }

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            if let openVersions {
                Button(GlanceCopy.edited, action: openVersions).buttonStyle(.plain)
                    .accessibilityHint("Shows every version")
            }
            if openVersions != nil, status != nil { Text(verbatim: "·").accessibilityHidden(true) }
            if let status {
                // One word fades into the next where it stands: resized in place, a long one slides past the edge.
                ZStack(alignment: isMine ? .trailing : .leading) {
                    Text(status).stands(as: "caption").id(status).transition(.opacity)
                }
                .opacity(isOutOfSight ? 0 : 1).accessibilityHidden(isOutOfSight)
                .motion(Motion.standard, value: isOutOfSight)
                .motion(Motion.standard, value: status)
            }
        }
        .font(.meta).foregroundStyle(Palette.muted)
        .padding(.horizontal, Metrics.Spacing.s).padding(.top, Metrics.Spacing.optical)
        .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
        .appears(Motion.fade)
        .opensRoom(status != nil || openVersions != nil)
    }
}
