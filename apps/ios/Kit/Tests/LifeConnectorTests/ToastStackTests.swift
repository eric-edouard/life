import CoreGraphics
import Foundation
import LifeNavigation
import Testing

private typealias Stack = ToastStack<String, String>

private func says(_ stack: Stack) -> [String] { stack.shown.map(\.content) }

@Test func toastsStandNewestFirstAndASubjectKeepsItsPlace() {
    var stack = Stack()
    stack.post("offline", about: "connection", stay: .untilWithdrawn)
    stack.post("copied", about: "copy", stay: .seconds(2))
    #expect(says(stack) == ["copied", "offline"])
    stack.post("back online", about: "connection", stay: .seconds(4))
    #expect(says(stack) == ["copied", "back online"])
}

@Test func aFourthToastSendsTheOldestToWaitForRoom() {
    var stack = Stack()
    for n in 1...4 { stack.post("\(n)", about: "\(n)", stay: .seconds(2)) }
    #expect(says(stack) == ["4", "3", "2"])
    #expect(stack.holds("1"))
    stack.dismiss("3")
    #expect(says(stack) == ["4", "2", "1"])
}

@Test func aStandingToastHePutAwayStaysQuietUntilItEndsOrTurnsIntoNews() {
    var stack = Stack()
    stack.post("offline", about: "connection", stay: .untilWithdrawn)
    stack.dismiss("connection")
    stack.post("offline, 2 waiting", about: "connection", stay: .untilWithdrawn)
    #expect(stack.shown.isEmpty)
    stack.post("back online", about: "connection", stay: .seconds(4))
    #expect(says(stack) == ["back online"])

    // The next outage speaks again.
    stack.dismiss("connection")
    stack.post("offline", about: "connection", stay: .untilWithdrawn)
    #expect(says(stack) == ["offline"])
    stack.dismiss("connection")
    stack.withdraw("connection")
    stack.post("offline", about: "connection", stay: .untilWithdrawn)
    #expect(says(stack) == ["offline"])
}

/// Put away as Life comes back: the news is a new toast in its place, never the one still flying off.
@Test func aToastThatComesBackIsANewOne() {
    var stack = Stack()
    stack.post("offline", about: "connection", stay: .untilWithdrawn)
    let first = stack.shown.map(\.id)
    stack.post("offline, 1 waiting", about: "connection", stay: .untilWithdrawn)
    #expect(stack.shown.map(\.id) == first)
    stack.dismiss("connection")
    stack.post("back online", about: "connection", stay: .seconds(4))
    #expect(stack.shown.map(\.id) != first)
}

/// A time that ran out as the toast was posted again (a late "1 sent", a new outage) never takes the new one.
@Test func anOldTimeNeverTakesWhatReplacedItsToast() throws {
    var stack = Stack()
    stack.post("back online", about: "connection", stay: .seconds(4))
    let first = try #require(stack.shown.first?.posting)
    stack.post("back online, 1 sent", about: "connection", stay: .seconds(4))
    stack.expire(posting: first)
    #expect(says(stack) == ["back online, 1 sent"])
    let second = try #require(stack.shown.first?.posting)
    stack.post("offline", about: "connection", stay: .untilWithdrawn)
    stack.expire(posting: second)
    #expect(says(stack) == ["offline"])
    stack.post("back online", about: "connection", stay: .seconds(4))
    stack.expire(posting: try #require(stack.shown.first?.posting))
    #expect(stack.shown.isEmpty)
}

@Test func aToastFollowsTheFingerAndResistsBeingPulledDown() {
    #expect(ToastSwipe.offset(of: CGSize(width: 30, height: -40)) == CGSize(width: 30, height: -40))
    let pulled = ToastSwipe.offset(of: CGSize(width: 0, height: 100)).height
    #expect(pulled > 0 && pulled < 60)
    #expect(ToastSwipe.offset(of: CGSize(width: 0, height: 5000)).height < 60)
}

@Test(arguments: [
    (CGSize(width: 0, height: -20), false),  // a nudge
    (CGSize(width: 0, height: 300), false),  // down
    (CGSize(width: 60, height: 5), false),
    (CGSize(width: 10, height: -90), true),
    (CGSize(width: -260, height: 20), true),
    (CGSize(width: 260, height: 20), true),
])
func onlyAFlickUpOrSidewaysSendsAToastAway(predicted: CGSize, goes: Bool) {
    let exit = ToastSwipe.exit(to: predicted)
    #expect((exit != nil) == goes)
    if let exit { #expect(exit.width * predicted.width >= 0 && exit.height * predicted.height >= 0) }
}

@Test func aLetGoToastGoesOnAtTheFingersSpeed() {
    let up = ToastSwipe.speed(of: CGSize(width: 0, height: -600), from: .zero, to: CGSize(width: 0, height: -300))
    #expect(up == 2)
    // Still being pulled down as it heads home: it coasts first.
    #expect(ToastSwipe.speed(of: CGSize(width: 0, height: 100), from: CGSize(width: 0, height: 50), to: .zero) == -2)
    #expect(ToastSwipe.speed(of: CGSize(width: 0, height: 100), from: .zero, to: .zero) == 0)
}

@Test func transientToastsAlwaysStackAbovePersistentOnes() {
    var stack = Stack()
    stack.post("copied", about: "copy", stay: .seconds(2))
    stack.post("offline", about: "connection", stay: .untilWithdrawn)
    stack.post("listening", about: "spoken", stay: .untilWithdrawn)
    #expect(says(stack) == ["copied", "listening", "offline"])

    stack.post("draft ready", about: "draft", stay: .seconds(5))
    #expect(says(stack) == ["draft ready", "copied", "listening"])
    #expect(stack.transientCount == 2)

    // Persistent turning transient moves above remaining persistent toasts.
    stack.post("back online", about: "connection", stay: .seconds(4))
    #expect(says(stack) == ["draft ready", "copied", "back online"])
    #expect(stack.transientCount == 3)

    // Transient turning persistent moves below remaining transient toasts.
    stack.post("offline again", about: "connection", stay: .untilWithdrawn)
    #expect(says(stack) == ["draft ready", "copied", "offline again"])
    #expect(stack.transientCount == 2)
}

@Test func swipeUpClearsSingleAndMultipleTransientToastsOnly() {
    // Single timed toast
    var single = Stack()
    single.post("saved", about: "save", stay: .seconds(3))
    #expect(single.dismissAllTransient() == 1)
    #expect(single.shown.isEmpty)

    // Persistent-only stack is untouched and not marked putAway
    var persistentOnly = Stack()
    persistentOnly.post("offline", about: "connection", stay: .untilWithdrawn)
    persistentOnly.post("listening", about: "spoken", stay: .untilWithdrawn)
    #expect(persistentOnly.dismissAllTransient() == 0)
    #expect(says(persistentOnly) == ["listening", "offline"])
    persistentOnly.post("offline, 1 waiting", about: "connection", stay: .untilWithdrawn)
    #expect(says(persistentOnly) == ["listening", "offline, 1 waiting"])

    // Several transient toasts (including queued beyond mostShown)
    var several = Stack()
    for n in 1...4 { several.post("n\(n)", about: "n\(n)", stay: .seconds(4)) }
    #expect(several.transientCount == 4)
    #expect(several.dismissAllTransient() == 4)
    #expect(several.shown.isEmpty)
    #expect(several.transientCount == 0)
}

@Test func mixedStackExpiryDuringSwipePreservesPersistentOrder() throws {
    var stack = Stack()
    stack.post("offline", about: "connection", stay: .untilWithdrawn)
    stack.post("listening", about: "spoken", stay: .untilWithdrawn)
    stack.post("first notice", about: "n1", stay: .seconds(5))
    let firstPosting = try #require(stack.shown.first?.posting)
    stack.post("second notice", about: "n2", stay: .seconds(5))
    #expect(says(stack) == ["second notice", "first notice", "listening"])

    // One transient toast expires mid-swipe before swipe-up completes.
    stack.expire(posting: firstPosting)
    #expect(says(stack) == ["second notice", "listening", "offline"])
    #expect(stack.transientCount == 1)

    // Swipe-up clears remaining transient toast(s) and preserves persistent order.
    #expect(stack.dismissAllTransient() == 1)
    #expect(says(stack) == ["listening", "offline"])
    #expect(stack.transientCount == 0)
}

@Test func toastSwipeDistinguishesUpFromSidewaysExit() throws {
    let up = try #require(ToastSwipe.exit(to: CGSize(width: 5, height: -90)))
    #expect(ToastSwipe.isUp(up))
    let right = try #require(ToastSwipe.exit(to: CGSize(width: 240, height: -20)))
    #expect(!ToastSwipe.isUp(right))
    let left = try #require(ToastSwipe.exit(to: CGSize(width: -240, height: 10)))
    #expect(!ToastSwipe.isUp(left))
}

@Test func pairingChangeClearsVisibleAndQueuedNotificationsOnly() {
    var stack = Stack()
    stack.post("connection", about: "connection", stay: .untilWithdrawn)
    for n in 1...5 { stack.post("push", about: "push-\(n)", stay: .seconds(5)) }
    stack.withdraw { $0.hasPrefix("push-") }
    #expect(says(stack) == ["connection"])
    #expect(stack.transientCount == 0)
    #expect(ToastSwipe.exit(to: CGSize(width: 0, height: -160), isTransient: false) == nil)
}

/// Regression #13: dismissing `connection` never suppresses `updateFailure`, and withdrawing clears putAway for a second identical failure.
@Test func dismissingConnectionNeverSuppressesUpdateFailureSubject() {
    var stack = Stack()
    stack.post("Your computer is updating", about: "connection", stay: .untilWithdrawn)
    stack.dismiss("connection")
    #expect(stack.shown.isEmpty)

    stack.withdraw("connection")
    stack.post("The update stopped", about: "updateFailure", stay: .untilWithdrawn)
    #expect(says(stack) == ["The update stopped"])

    // User dismisses first failure, then unseenFailureKey becomes nil -> withdraw clears putAway.
    stack.dismiss("updateFailure")
    #expect(stack.shown.isEmpty)
    stack.withdraw("updateFailure")

    // Second failure with identical wording appears cleanly.
    stack.post("The update stopped", about: "updateFailure", stay: .untilWithdrawn)
    #expect(says(stack) == ["The update stopped"])
}
