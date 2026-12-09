import Foundation
import Testing

@testable import LifeConnector

@Test func theAppOpensOnLifeColdOrAfterFiveMinutesAwayElseOnTheLastTab() {
    let away = Date(timeIntervalSince1970: 1_000_000)
    #expect(launchTab(last: nil, awaySince: nil, now: away, target: nil) == .life)
    #expect(launchTab(last: .messaging, awaySince: away, now: away + 299, target: nil) == .messaging)
    #expect(launchTab(last: .messaging, awaySince: away, now: away + 300, target: nil) == .life)
    // An end-to-end run's shorter limit (`-e2eAwayLimit`).
    #expect(launchTab(last: .messaging, awaySince: away, now: away + 6, target: nil, limit: 5) == .life)
}

@Test func aNotificationOrLinkOpensItsTargetsTabWhateverIsSelected() {
    let away = Date(timeIntervalSince1970: 1_000_000)
    // A push for a chat while Life is selected; one for an ask, or `screen=thread`, while Messaging is.
    #expect(launchTab(last: .life, awaySince: away, now: away + 10, target: .messaging) == .messaging)
    #expect(launchTab(last: .messaging, awaySince: away, now: away + 10, target: .life) == .life)
    #expect(launchTab(last: nil, awaySince: nil, now: away, target: .messaging) == .messaging)
}

/// iOS delivers a link or a push's tap before the scene is active again: the tab it selected stays, even after 5 minutes
/// away; and a trip to Control Center (inactive, never background) keeps the tab he is on.
@MainActor @Test func aLinkOnTheWayBackKeepsItsTabAndOnlyABackgroundReturnMovesToLife() {
    let away = Date(timeIntervalSince1970: 1_000_000)
    let pages = TabbedPages<FakePage> { _ in }

    pages.selectedTab = .messaging
    pages.cameBack(at: away)
    #expect(pages.selectedTab == .messaging)

    pages.wentAway(at: away)
    pages.closeAll(in: .messaging)
    pages.cameBack(at: away + 600)
    #expect(pages.selectedTab == .messaging)

    pages.selectedTab = .life
    pages.wentAway(at: away)
    pages.replace(with: .chat)
    pages.cameBack(at: away + 600)
    #expect(pages.selectedTab == .messaging)

    // A modal (the pendant, settings) has no tab of its own: after 5 minutes he is back on Life, the modal on top.
    pages.closeAll(in: .messaging)
    pages.wentAway(at: away)
    pages.replace(with: .settings)
    pages.cameBack(at: away + 600)
    #expect(pages.selectedTab == .life)
    #expect(pages.modals.count == 1)

    // A tab chosen before he left is no link: after 5 minutes he is back on Life.
    pages.closeAll(in: .messaging)
    pages.wentAway(at: away)
    pages.cameBack(at: away + 600)
    #expect(pages.selectedTab == .life)
}
