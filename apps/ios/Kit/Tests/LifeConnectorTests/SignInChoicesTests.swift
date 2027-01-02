import Foundation
import LifeTransport
import LifeWire
import Testing

/// Regression tests for `SiteSignIn.Flow`: saved-login hierarchy under `life-ui-ux-design`, single-shot initial matching,
/// Face ID cancellation, 1Password failure + refresh without automatic retries, and explicit manual entry.
@Suite("Sign-in saved-login flow and hierarchy")
internal struct SignInChoicesTests {
    @Test("Visual hierarchy: 0 picks -> manual primary; 1 pick -> single primary; 2+ picks -> equal secondary")
    internal func savedPickHierarchy() {
        let fresh: SiteSignIn.Flow = SiteSignIn.Flow()
        #expect(!SiteSignIn.Flow.suppressesCardRecommendation(pickCount: 0))
        #expect(SiteSignIn.Flow.suppressesCardRecommendation(pickCount: 1))
        #expect(SiteSignIn.Flow.suppressesCardRecommendation(pickCount: 2))

        #expect(fresh.savedPickEmphasis(pickCount: 1) == .primary)
        #expect(fresh.savedPickEmphasis(pickCount: 2) == .secondary)
        #expect(fresh.manualSubmitEmphasis(pickCount: 0, hasTypedPassword: false) == .primary)
        #expect(fresh.manualSubmitEmphasis(pickCount: 1, hasTypedPassword: false) == .secondary)
        #expect(fresh.manualSubmitEmphasis(pickCount: 1, hasTypedPassword: true) == .primary)
    }

    @Test("Single-shot initial match: re-appear never triggers a duplicate submission")
    internal func singleShotInitialMatch() {
        var flow: SiteSignIn.Flow = SiteSignIn.Flow()
        var submitCount: Int = 0

        if let id = flow.beginOnAppear(initialMatchID: "phone:billing") {
            let started: Bool = flow.startMatch(id)
            #expect(started)
            submitCount += 1
        }
        // Simulating a view re-appear while returning from another tab or after refresh must never re-fire.
        let secondAppear: String? = flow.beginOnAppear(initialMatchID: "phone:billing")
        #expect(secondAppear == nil)
        #expect(submitCount == 1)
    }

    @Test("Face ID cancellation sends nothing, clears busy, never auto-retries, and keeps saved choices reachable")
    internal func faceIDCancelLeavesRouteBack() {
        var flow: SiteSignIn.Flow = SiteSignIn.Flow()
        var submitCount: Int = 0

        let initial: String? = flow.beginOnAppear(initialMatchID: "phone:billing")
        #expect(initial == "phone:billing")
        let startedFirst: Bool = flow.startMatch("phone:billing")
        #expect(startedFirst)

        // Face ID cancelled before reading password -> no network submission.
        flow.finishSavedPasswordMissing(stillExists: true)
        #expect(submitCount == 0)
        #expect(!flow.isBusy)
        #expect(flow.busyMatchID == nil)
        #expect(flow.said == nil)
        #expect(flow.step == .login)

        // Re-appear must not auto-retry.
        let reappear: String? = flow.beginOnAppear(initialMatchID: "phone:billing")
        #expect(reappear == nil)
        #expect(submitCount == 0)

        // User can explicitly tap the saved login again and proceed.
        let startedRetry: Bool = flow.startMatch("phone:billing")
        #expect(startedRetry)
        submitCount += 1
        flow.finish(answer: .init(outcome: .signedIn, why: "ok"), from: .login)
        #expect(submitCount == 1)
        #expect(flow.isDone)
    }

    @Test("Deleted saved login during Face ID reports plain message without submitting")
    internal func deletedSavedLoginReportsMessage() {
        var flow: SiteSignIn.Flow = SiteSignIn.Flow()
        let started: Bool = flow.startMatch("phone:gone")
        #expect(started)
        flow.finishSavedPasswordMissing(stillExists: false)
        #expect(!flow.isBusy)
        #expect(flow.said == "That saved login is no longer on this phone.")
    }

    @Test("1Password failure refreshes matches once, never auto-retries, and keeps choices reachable")
    internal func onePasswordFailureRefreshesOnceNoAutoRetry() {
        var flow: SiteSignIn.Flow = SiteSignIn.Flow()
        var submitCount: Int = 0
        var refreshCount: Int = 0

        if let id = flow.beginOnAppear(initialMatchID: "1password:v1:i1") {
            let started: Bool = flow.startMatch(id)
            #expect(started)
            submitCount += 1
        }
        let shouldRefresh: Bool = flow.finish(
            errorReason: "That 1Password item changed.", from: .login, isFailed: true, refreshesMatches: true)
        if shouldRefresh { refreshCount += 1 }

        #expect(submitCount == 1)
        #expect(refreshCount == 1)
        #expect(!flow.isBusy)
        #expect(flow.said == "That 1Password item changed.")
        // Re-appear after match list refreshes must never auto-retry.
        let reappear: String? = flow.beginOnAppear(initialMatchID: "1password:v1:i1")
        #expect(reappear == nil)
        #expect(submitCount == 1)
        // Explicit retry by tap works.
        let retried: Bool = flow.startMatch("1password:v1:i2")
        #expect(retried)
        submitCount += 1
        #expect(submitCount == 2)
    }

    @Test("Explicit manual selection triggers zero auto-submits and keeps saved picks quietly reachable")
    internal func explicitManualEntryKeepsSavedChoicesQuiet() {
        var flow: SiteSignIn.Flow = SiteSignIn.Flow()
        var submitCount: Int = 0

        let initial: String? = flow.beginOnAppear(initialMatchID: nil)
        #expect(initial == nil)
        #expect(submitCount == 0)
        #expect(flow.isManualEntry)
        // Saved pick drops to quiet secondary while in explicit manual entry, even with 1 saved login.
        #expect(flow.savedPickEmphasis(pickCount: 1, hasTypedPassword: false) == .secondary)
        #expect(flow.manualSubmitEmphasis(pickCount: 1, hasTypedPassword: false) == .secondary)
        #expect(flow.manualSubmitEmphasis(pickCount: 1, hasTypedPassword: true) == .primary)

        // User can still switch back to a saved pick cleanly by tapping it.
        let switched: Bool = flow.startMatch("phone:billing")
        #expect(switched)
        submitCount += 1
        #expect(!flow.isManualEntry)
        #expect(submitCount == 1)
    }

    @Test("A browser turn queues presses and drags in order, drops stale actions, and settles cleanly")
    internal func browserTurnQueuesPressesAndDragsInOrder() throws {
        let look: (String, String) throws -> BrowserTurn.Answer = { outcome, generation in
            let view = #""view":{"generation":"\#(generation)","width":300,"height":400,"picture":"AAEC"}"#
            return try JSONDecoder().decode(
                BrowserTurn.Answer.self, from: Data(#"{"outcome":"\#(outcome)","why":"?",\#(view)}"#.utf8))
        }
        var flow = BrowserTurn.Flow()
        flow.press(x: 1, y: 1)
        flow.drag(fromX: 1, fromY: 1, toX: 20, toY: 1)
        #expect(flow.actions.isEmpty, "no picture, no action")

        flow.finishLook(answer: try look("waiting", "a"), after: nil)
        #expect(flow.view?.picture == Data([0, 1, 2]))
        flow.press(x: 10, y: 20)
        flow.drag(fromX: 10, fromY: 30, toX: 120, toY: 30)
        flow.finishLook(answer: try look("waiting", "a"), after: flow.actions[0])
        #expect(flow.actions == [.drag(generation: "a", fromX: 10, fromY: 30, toX: 120, toY: 30)])

        // Out of reach, his Mac still holds it: the picture stays, the sent action is never sent twice.
        flow.failLook(.unreachable, after: flow.actions[0])
        #expect(flow.isActive)
        #expect(flow.view != nil)
        #expect(flow.actions.isEmpty)

        // An action on a picture since replaced is dropped with it.
        flow.press(x: 5, y: 5)
        flow.finishLook(answer: try look("waiting", "b"), after: nil)
        #expect(flow.actions.isEmpty)

        var gone = flow
        gone.failLook(.failed("this CAPTCHA is closed: start the sign-in again."), after: nil)
        #expect(!gone.isActive)
        #expect(gone.view == nil)

        var stopped = flow
        stopped.stop()
        stopped.finishLook(answer: try look("waiting", "b"), after: nil)
        #expect(!stopped.isActive, "a look that comes back late brings nothing back")

        flow.finishLook(answer: .init(outcome: .codeNeeded, why: "a code"), after: nil)
        #expect(!flow.isActive)
        #expect(flow.endedOutcome == .codeNeeded)
        #expect(flow.view == nil)

        var signIn = SiteSignIn.Flow()
        signIn.finish(answer: .init(outcome: .captchaNeeded, why: "the site shows a CAPTCHA"), from: .login)
        #expect(signIn.step == .captcha)
        var incomplete = SiteSignIn.Flow()
        incomplete.finish(answer: .init(outcome: .approvalNeeded, why: ""), from: .login)
        #expect(incomplete.step == .login)
        #expect(incomplete.approval == nil)
        #expect(incomplete.said != nil)

        var redirect = BrowserTurn.Flow()
        let approval = SiteSignIn.Approval(
            kind: .redirect, targetOrigin: "https://id.example", targetHost: "id.example")
        redirect.finishLook(answer: .init(outcome: .approvalNeeded, why: "redirect", approval: approval), after: nil)
        var redirected = signIn
        redirected.finishBrowserTurn(outcome: .approvalNeeded, why: nil, challenge: redirect.challenge)
        #expect(redirected.step == .approval)
        #expect(redirected.approval == approval)

        signIn.finishBrowserTurn(outcome: .codeNeeded, why: "a code")
        #expect(signIn.step == .code)
        #expect(signIn.said == nil)

        var page = BrowserTurn.Flow()
        page.finishLook(answer: try look("solved", "a"), after: nil)
        #expect(page.isDone)
        #expect(!page.isActive)
        #expect(page.view == nil)
    }

    @Test("What became of an action is read, and nothing of it from an older or a later host")
    internal func appliedIsReadTolerantly() throws {
        let read: (String) throws -> BrowserTurn.Applied? = {
            try JSONDecoder().decode(
                BrowserTurn.Answer.self, from: Data(#"{"outcome":"waiting","why":""\#($0)}"#.utf8)
            ).applied
        }
        #expect(try read("") == nil)
        #expect(try read(#","applied":"sent""#) == .sent)
        #expect(try read(#","applied":"stale""#) == .stale)
        #expect(try read(#","applied":"missed""#) == .missed)
        #expect(try read(#","applied":"of a later Life""#) == .unknown)
    }

    @Test("A tap that never reached the page is said until the next one does or the page is another")
    internal func aTapThatDidNotLandIsSaid() {
        let look: (BrowserTurn.Applied?, String) -> BrowserTurn.Answer = { applied, generation in
            .init(
                outcome: .waiting, why: "",
                view: .init(generation: generation, width: 300, height: 400, picture: Data()), applied: applied)
        }
        var flow = BrowserTurn.Flow()
        flow.finishLook(answer: look(nil, "a"), after: nil)
        for applied in [BrowserTurn.Applied.missed, .stale] {
            flow.press(x: 1, y: 1)
            flow.press(x: 2, y: 2)
            flow.finishLook(answer: look(applied, "a"), after: flow.actions[0])
            #expect(flow.notLanded == "That tap didn’t land. Tap again.")
            #expect(flow.actions.count == 1, "the next one still goes")
            flow.finishLook(answer: look(nil, "a"), after: nil)
            #expect(flow.notLanded != nil, "a look that only reads leaves it up")
            flow.finishLook(answer: look(.sent, "a"), after: flow.actions[0])
            #expect(flow.notLanded == nil)
        }

        // Tapped on a picture since replaced: never sent, so said too, until the page is another again.
        flow.press(x: 1, y: 1)
        flow.press(x: 2, y: 2)
        flow.finishLook(answer: look(.sent, "b"), after: flow.actions[0])
        #expect(flow.actions.isEmpty)
        #expect(flow.notLanded == "That tap didn’t land. Tap again.")
        flow.finishLook(answer: look(nil, "c"), after: nil)
        #expect(flow.notLanded == nil)

        flow.drag(fromX: 1, fromY: 1, toX: 9, toY: 1)
        flow.finishLook(answer: look(.missed, "c"), after: flow.actions[0])
        #expect(flow.notLanded == "That drag didn’t land. Try again.")
        flow.scroll(x: 1, y: 1, dx: 0, dy: 9)
        flow.finishLook(answer: look(.stale, "c"), after: flow.actions[0])
        #expect(flow.notLanded == nil, "a scroll says nothing")
    }

    @Test("Only a look that reads gives way to what he does, never one that carries an action")
    internal func onlyAnIdleLookGivesWay() {
        let press = BrowserTurn.Action.press(generation: "a", x: 1, y: 1)
        let idle = BrowserTurn.LookRequest(ref: "dec_1", cardVersion: "v1")
        #expect(idle.givesWay(to: [press]))
        #expect(!idle.givesWay(to: []))
        let acting = BrowserTurn.LookRequest(ref: "dec_1", cardVersion: "v1", action: press)
        #expect(!acting.givesWay(to: [press, press]))
    }
}
