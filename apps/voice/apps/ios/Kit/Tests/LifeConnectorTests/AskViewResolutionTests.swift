@testable import LifeThreadState
@testable import LifeWire
import Testing

/// Each resolution the Ask view can get: what it shows next, and what the field may target on it.
@Test func theAskViewTakesEachResolution() {
    let latest = { (ref: String) in ref == "dec_old" ? "dec_new" : ref }
    func applied(_ resolution: LifeLinkRead.Resolution, link: String? = "obs_1", fetched: LifeLinkRead? = nil)
        -> (CardViewResolution.Phase, CardViewResolution.OpenedAskChange?)
    {
        var view = CardViewResolution()
        let change = view.apply(resolution, link: link, fetched: fetched, latest: latest)
        return (view.phase, change)
    }
    // A found ask opens the newest card standing in for it.
    #expect(applied(.ask("dec_old")) == (.ask("dec_new"), .open("dec_new")))
    // A fetched link: its ref is targeted; a missing one settles; none yet stays unresolved; a push's targets nothing.
    #expect(applied(.fetched, fetched: .text("Words")) == (.evidence, .evidence("obs_1")))
    #expect(applied(.fetched, fetched: .text("(deleted)")) == (.evidence, .clear))
    #expect(applied(.fetched) == (.evidence, .unresolve))
    #expect(applied(.fetched, link: nil, fetched: .text("Words")) == (.evidence, nil))
    #expect(applied(.unreachable) == (.unreachable, nil))
    #expect(applied(.failed("Couldn’t read this card.")) == (.failed("Couldn’t read this card."), nil))
    #expect(applied(.notFound) == (.notFound, .clear))
}

/// Regression case `ask-view-stale-pairing`: a resolution for another pairing changes nothing on the Ask view.
@Test func aStalePairingLeavesTheAskViewAsItWas() {
    var view = CardViewResolution()
    _ = view.apply(.ask("dec_1"), link: nil, fetched: nil, latest: { $0 })
    #expect(view.apply(.stalePairing, link: nil, fetched: nil, latest: { $0 }) == nil)
    #expect(view.phase == .ask("dec_1") && view.ref == "dec_1")
    var loading = CardViewResolution()
    #expect(loading.apply(.stalePairing, link: nil, fetched: nil, latest: { $0 }) == nil)
    #expect(loading.phase == .loading && loading.ref == nil)
}
