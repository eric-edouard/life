import SwiftUI

/// How the thread is laid out (docs/glossary.md, "thread layout"), kept on the phone (never sent): one turn on the
/// screen, or every turn stacked. Only `ThreadView`'s outer view reads it; what a turn shows is the same in both.
enum ThreadLayout: String, CaseIterable {
    case turnByTurn = "Turn by turn", threaded = "Threaded"

    static let key = "threadLayout"
}

/// The thread layout as one row of pills, beside Appearance.
struct ThreadLayoutRow: View {
    @AppStorage(ThreadLayout.key) private var layout = ThreadLayout.turnByTurn

    var body: some View {
        SettingValueRow(
            title: "Thread", choices: ThreadLayout.allCases.map(\.rawValue), selection: layout.rawValue
        ) { layout = ThreadLayout(rawValue: $0) ?? .turnByTurn }
    }
}
