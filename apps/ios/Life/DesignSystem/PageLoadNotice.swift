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

    var body: some View {
        let isUpdating = title == GlanceCopy.canTReachYourComputer && hostUpdates?.isUpdatingComputer == true
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            NoticeBlock(
                title: isUpdating ? "Your computer is updating" : title,
                message: isUpdating ? "It’ll open once your computer is back." : message)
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
