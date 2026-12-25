import LifeNavigation
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// What Life needs set up or repaired that no alert above says: each opens its fix, or its own page.
struct FixRows: View {
    let fixes: [RequestForOwner]
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if !fixes.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                ForEach(fixes) { fix in
                    SettingsRowButton(
                        title: fix.title, isFlagged: fix.isBrokenSetup, id: AID.askRow(fix.ref),
                        zooming: {
                            if fix.isBrokenSetup {
                                door.openFix(of: fix, zoom: .from($0))
                            } else {
                                door.openAsk(.ref(fix.ref), zoom: .from($0))
                            }
                        })
                }
            }
        }
    }
}

/// Voices to name and people Life isn't sure of, each opening where it is answered.
struct WhoRows: View {
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let asks = cards.whoAsks
        let voices = asks.count { $0.requestForOwner?.group == .voice }
        let rows = CardRow.rows(of: asks.map(\.ref), ask: cards.ask)
        if !rows.isEmpty {
            SettingsGroupTitle(title: "Who is this?")
            ForEach(rows, id: \.self) { row in
                switch row {
                case .voices:
                    SettingsRowButton(
                        title: PhoneCopy.nameVoices(voices), id: AID.voicesRow,
                        zooming: {
                            door.openAsk(.voices(), zoom: .from($0))
                        })
                case .people(let refs):
                    SettingsRowButton(
                        title: PhoneCopy.confirmPeople(refs.count), id: AID.peopleRow,
                        zooming: {
                            door.openAsk(.people(refs), zoom: .from($0))
                        })
                case .ask(let ref):
                    if let ask = cards.ask(ref) {
                        SettingsRowButton(
                            title: ask.title, id: AID.askRow(ref), zooming: { door.openAsk(.ref(ref), zoom: .from($0)) }
                        )
                    }
                case .matter: EmptyView()
                }
            }
        }
    }
}
