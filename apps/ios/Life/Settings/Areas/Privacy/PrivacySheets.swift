import LifeWire
import SwiftUI

/// A sheet over one of Privacy's pages.
enum PrivacySheet {
    /// One source, by Life's id.
    case source(String)
    /// One connected app, by its name.
    case app(String)
    case connectApp, otherServices
    /// How far back Life reads.
    case history
    case onePassword
    /// Connecting someone's Life with his: `person` when he came from their page, `hasCode` to use their invite.
    case connectLife(Party?, hasCode: Bool)
    /// His instructions for one Life's questions, by its id.
    case lifeInstructions(String)
}

struct PrivacySheetView: View {
    let sheet: PrivacySheet
    let close: () -> Void

    var body: some View {
        switch sheet {
        case .source(let id): SourceSheet(id: id, close: close)
        case .app(let name): ConnectedAppSheet(name: name, close: close)
        case .connectApp: ConnectAppSheet(close: close)
        case .otherServices: OtherServicesSheet(close: close)
        case .history: HistorySheet(close: close)
        case .onePassword: OnePasswordSheet(close: close)
        case .connectLife(let person, let hasCode):
            ConnectLifeSheet(person: person, hasCode: hasCode, close: close)
        case .lifeInstructions(let id): LifeInstructionsSheet(id: id, close: close)
        }
    }
}
