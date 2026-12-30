import Foundation
import LifeReadState
import Testing

@MainActor @Test func reportingNeedsCurrentAuthorityAfterAStop() throws {
    let name = UUID().uuidString
    let prefs = try #require(UserDefaults(suiteName: name))
    defer { prefs.removePersistentDomain(forName: name) }
    let period = ReportingPeriod("usage", defaults: prefs)
    period.read(0, client: "a", on: true, start: nil)
    #expect(period.since == nil)
    period.read(0, client: "a", on: true, start: 100)
    let off = period.begin(client: "a", on: false)
    period.read(off, client: "a", on: true, start: 200)
    #expect(period.since == nil)
    period.finish(off, client: "a", enabled: false)
    period.read(0, client: "a", on: true, start: 200)
    #expect(period.since == nil)
    let reopened = ReportingPeriod("usage", defaults: prefs)
    reopened.read(0, client: "a", on: true, start: 100)
    #expect(reopened.since == nil)
    reopened.read(0, client: "a", on: true, start: 200)
    #expect(reopened.since == 200)
    let stop = reopened.begin(client: "a", on: false)
    let resume = reopened.begin(client: "a", on: true)
    reopened.finish(stop, client: "a", enabled: false)
    reopened.read(resume, client: "a", on: true, start: 200)
    #expect(reopened.since == nil)
    reopened.finish(resume, client: "a", enabled: true)
    reopened.read(reopened.version, client: "a", on: true, start: 200)
    #expect(reopened.since == 200)
    reopened.reset()
    reopened.read(0, client: "a", on: true, start: 300)
    #expect(reopened.since == nil)
    reopened.read(reopened.version, client: "b", on: true, start: 100)
    #expect(reopened.since == 100)
}
