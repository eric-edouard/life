import Foundation
import Testing

@testable import LifeConnector

@Test func theAppOpensOnLifeColdOrAfterFiveMinutesAwayElseOnTheLastTab() {
    let away = Date(timeIntervalSince1970: 1_000_000)
    #expect(launchTab(last: nil, awaySince: nil, now: away) == .life)
    #expect(launchTab(last: .messaging, awaySince: away, now: away + 299) == .messaging)
    #expect(launchTab(last: .messaging, awaySince: away, now: away + 300) == .life)
}
