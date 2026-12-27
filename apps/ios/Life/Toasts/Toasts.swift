import Glance
import LifeNavigation
import LifeUI
import SwiftUI

/// What one toast says: a mark, a few words, and more on a tap.
struct Toast: Equatable {
    /// What a toast is about; a new one about the same takes the old one's place.
    nonisolated enum Subject: Hashable, Sendable {
        /// Life out of reach, then back (`ConnectionToast`).
        case connection
        /// A computer update failed or rolled back (`ConnectionToast`).
        case updateFailure
        /// Pendant heard "Hey Life" while he is away from the Life thread (`SpokenListeningToast`).
        case spokenListening
        /// Signed in on a card with a typed password: Save or Update the login on this phone (`LifeStore+SignIn`).
        case loginSaveOffer
        /// A first screen card of Settings put off, with Undo (`PutAwayButton`).
        case settingsReminder
        /// Hide in Life confirmation with Undo (`LifeStore+HiddenInLife`).
        case hiddenInLife
        /// A passing notice any screen posts, keyed by its words.
        case notice(String)
        /// A foreground notification routed through `ToastHost`, keyed by its stable event subject.
        case notification(String)
        /// The component gallery's.
        case sample(Int)
    }

    /// Optional inline button shown beside the toast title (e.g. Undo on a voice-named toast).
    struct Action: Equatable {
        let label: String
        let run: @MainActor () -> Void

        /// By what he reads: `ConnectionToast` makes its action again each time it draws, and one never equal to the last
        /// had it post, draw and post without end, his computer out of reach.
        static func == (lhs: Self, rhs: Self) -> Bool { lhs.label == rhs.label }
    }

    /// Optional callback run ONLY when the user explicitly dismisses the toast (swipe or accessibility Dismiss),
    /// never on programmatic `withdraw`.
    struct Dismiss: Equatable {
        let run: @MainActor () -> Void

        static func == (lhs: Self, rhs: Self) -> Bool { true }
    }

    let mark: Glyph.Mark
    /// A "Hey Life" ask's: its mark (`HeyLifeMark`) in place of `mark`.
    var heyLife: HeyLifePresentation?
    /// The mark in `ok` green: something went through.
    var isDone = false
    /// The mark in `flag` colour: something failed or needs attention.
    var isProblem = false
    let title: String
    /// Beside the title, quieter: since when, how many.
    var detail: String?
    /// Under the title once he taps the toast; nil: a tap does nothing.
    var more: String?
    /// Optional trailing inline action button (e.g. Undo).
    var action: Action?
    /// Optional handler for explicit user dismissal (swipe or accessibility Dismiss).
    var onDismiss: Dismiss?
    /// The action drawn as the thread's quiet pill, as the same action is there (a "Hey Life" ask's).
    var isActionPill = false
    var accessibilityID = ""

    /// The title and its detail, as VoiceOver says them.
    var spoken: String { [title, detail].compactMap(\.self).joined(separator: " · ") }
}

/// The app's toasts: any screen posts one, `ToastHost` alone draws them.
@Observable final class Toasts {
    typealias Stack = ToastStack<Toast.Subject, Toast>

    /// A toast as it landed, counted so the same words twice are two.
    struct Arrival: Equatable {
        let count: Int
        let toast: Toast
    }

    private(set) var stack = Stack()
    /// The last toast to land: felt as a tap, said by VoiceOver.
    private(set) var arrival: Arrival?
    /// Where the header of the page in front ends, from the top of the screen (`toastsUnderHeader`); nil: not said yet.
    private(set) var headerFoot: CGFloat?

    /// Cards on screen that say Life is out of reach themselves: no toast says it over them (`saysOutOfReach`).
    private(set) var outOfReachCards = 0

    func outOfReachCard(isShown: Bool) { outOfReachCards += isShown ? 1 : -1 }

    /// Another page or another header: the toasts glide under it.
    func settle(under foot: CGFloat) {
        guard foot != headerFoot else { return }
        // With none on screen nothing glides, and no page change pays for an animation.
        guard !stack.shown.isEmpty else {
            headerFoot = foot
            return
        }
        Motion.animate(Motion.toast) { headerFoot = foot }
    }

    func post(_ toast: Toast, about subject: Toast.Subject, stay: Stack.Stay) {
        let said = stack.content(about: subject)
        Motion.animate(Motion.toast) { stack.post(toast, about: subject, stay: stay) }
        // News said again lands again; a standing toast whose details change does not.
        guard stack.holds(subject), stay != .untilWithdrawn || toast.title != said?.title else { return }
        arrival = Arrival(count: (arrival?.count ?? 0) + 1, toast: toast)
    }

    /// What the toast says is over.
    func withdraw(_ subject: Toast.Subject) {
        Motion.animate(Motion.toast) { stack.withdraw(subject) }
    }

    func clearNotifications() {
        stack.withdraw { subject in
            if case .notification = subject { return true }
            return false
        }
        arrival = nil
    }

    /// The time of `entry`, as it was posted then, is up.
    func expire(_ entry: Stack.Entry) {
        Motion.animate(Motion.toast) { stack.expire(posting: entry.posting) }
    }

    /// He put it away.
    func dismiss(_ subject: Toast.Subject) {
        Motion.animate(Motion.toast) { stack.dismiss(subject) }
    }

    /// He swiped up: clears every temporary toast while keeping standing toasts untouched.
    func dismissAllTransient() {
        Motion.animate(Motion.toast) { _ = stack.dismissAllTransient() }
    }
}
