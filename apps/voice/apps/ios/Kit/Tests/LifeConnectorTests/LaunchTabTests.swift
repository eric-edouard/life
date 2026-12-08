import Foundation
import Testing

@testable import LifeConnector

@Test func theAppOpensOnLifeColdOrAfterFiveMinutesAwayElseOnTheLastTab() {
    let away = Date(timeIntervalSince1970: 1_000_000)
    #expect(launchTab(last: nil, awaySince: nil, now: away, target: nil) == .life)
    #expect(launchTab(last: .messaging, awaySince: away, now: away + 299, target: nil) == .messaging)
    #expect(launchTab(last: .messaging, awaySince: away, now: away + 300, target: nil) == .life)
}

@Test func aNotificationOrLinkOpensItsTargetsTabWhateverIsSelected() {
    let away = Date(timeIntervalSince1970: 1_000_000)
    // A push for a chat while Life is selected; one for an ask, or `screen=thread`, while Messaging is.
    #expect(launchTab(last: .life, awaySince: away, now: away + 10, target: .messaging) == .messaging)
    #expect(launchTab(last: .messaging, awaySince: away, now: away + 10, target: .life) == .life)
    #expect(launchTab(last: nil, awaySince: nil, now: away, target: .messaging) == .messaging)
}
