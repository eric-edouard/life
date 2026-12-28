import Glance
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// Shared unreachable or failed notice with a quiet retry button, used across full-screen pages (`Ask`, `Matter`,
/// `Profile`) when a read could not finish.
struct PageLoadNotice: View {
    let title: String
    var message: String? = nil
    var isDisabled = false
    /// The connection toast floats under the header whenever Life is out of reach: the notice starts below it.
    var isUnderToast = false
    let retry: () -> Void
    @Environment(HostUpdates.self) private var hostUpdates: HostUpdates?
    @Environment(\.lifeReach) private var reach

    var body: some View {
        let isUnreachableTitle = title == GlanceCopy.canTReachYourComputer
        let isUpdating = isUnreachableTitle && hostUpdates?.isUpdatingComputer == true
        let isUnknownPhone = isUnreachableTitle && reach == .unknownPhone
        let resolvedTitle =
            isUpdating
            ? "Your computer is updating"
            : isUnknownPhone ? "Your computer doesn’t know this \(DestinationCopy.phone) right now." : title
        let resolvedMessage =
            isUpdating
            ? "It’ll open once your computer is back."
            : isUnknownPhone ? "It’ll open once your computer knows it again." : message
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            NoticeBlock(title: resolvedTitle, message: resolvedMessage)
            Button(PhoneCopy.tryAgain, action: retry)
                .buttonStyle(.pill(.quiet))
                .disabled(isDisabled)
        }
        .padding(.top, isUnderToast ? Metrics.tapTarget + Metrics.Spacing.s : Metrics.Spacing.xl)
        .arrivesAfterLoading(1)
    }

    static func unreachable(isDisabled: Bool = false, retry: @escaping () -> Void) -> Self {
        Self(
            title: GlanceCopy.canTReachYourComputer,
            message: "It’ll open once your computer answers.",
            isDisabled: isDisabled,
            isUnderToast: true,
            retry: retry
        )
    }

    static func failed(
        _ message: String = "Life ran into a problem.", isDisabled: Bool = false, retry: @escaping () -> Void
    )
        -> Self
    {
        Self(title: "Couldn’t open", message: message, isDisabled: isDisabled, retry: retry)
    }
}
