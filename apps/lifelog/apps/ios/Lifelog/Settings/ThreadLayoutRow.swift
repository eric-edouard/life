import LifeConnector
import SwiftUI

/// How the thread is laid out (docs/glossary.md, "thread layout"), kept on the phone (a change goes with his next words): every turn stacked,
/// one turn a page, or stacked with the last turn a page. Only `ThreadView`'s outer view reads it; what a turn shows is
/// the same in every mode.
enum ThreadLayout: String, CaseIterable {
    case threaded = "Threaded", pager = "Pager", mix = "Mix"

    static let key = "threadLayout"

    /// The layout as a phone change says it.
    var change: PhoneChange.Value {
        switch self {
        case .threaded: .threaded
        case .pager: .pager
        case .mix: .mix
        }
    }
}

/// The thread layout as one row of pills, beside Appearance.
struct ThreadLayoutRow: View {
    @AppStorage(ThreadLayout.key) private var layout = ThreadLayout.pager
    @Environment(LifeStore.self) private var life

    var body: some View {
        SettingValueRow(
            title: "Thread", choices: ThreadLayout.allCases.map(\.rawValue), selection: layout.rawValue
        ) {
            layout = ThreadLayout(rawValue: $0) ?? .pager
            life.thread.note(.threadLayout, layout.change)
        }
    }
}
