import ServerAPI
import SwiftUI

/// The rows every settings turn shares: a value the server holds, and the build's words.

extension Bundle {
    /// "1.0 (20261120.0412) · 0e1a221": the version, the build's date and its commit (`build-stamp.txt`, the build phase in `project.yml`).
    var buildWords: String {
        let commit = url(forResource: "build-stamp", withExtension: "txt").flatMap {
            try? String(contentsOf: $0, encoding: .utf8)
        }?.trimmingCharacters(in: .whitespacesAndNewlines)
        return [appVersion, commit].compactMap { $0 }.joined(separator: " · ")
    }
}

/// A row for a value the server holds: asking, then the value; his change shows at once, then "Saved" for 2 s, or goes
/// back with the reason. Out of reach (`outOfReach`, the `OutOfReachNotice` title) it says so in place of asking.
struct ServerRow<Value: Sendable & Equatable, Trailing: View>: View {
    let title: String
    var icon: String?
    var detail: String?
    let value: ServerValue<Value>
    var outOfReach: String?
    @ViewBuilder let trailing: (Value) -> Trailing
    @State private var isSaved = false

    var body: some View {
        let isWaiting = value == .asking && outOfReach != nil
        Row(
            title: title, icon: icon, detail: isWaiting ? outOfReach : detail,
            state: isWaiting ? .known : value.rowState(isSaved: isSaved)
        ) {
            if let shown = value.shown { trailing(shown) }
        }
        .savedFlash(value, $isSaved)
    }
}

extension ServerValue {
    /// As a row shows it; `isSaved`: "Saved", for 2 s after the server took his change (`savedFlash`).
    func rowState(isSaved: Bool) -> RowState {
        switch self {
        case .asking: .asking
        case .saving: .saving
        case .refused(_, let message): .refused(message)
        case .known: isSaved ? .saved : .known
        }
    }
}

extension View {
    /// `isSaved` for 2 s once `value` goes from saving to known: the server took his change.
    func savedFlash<T>(_ value: ServerValue<T>, _ isSaved: Binding<Bool>) -> some View {
        onChange(of: value) { old, new in
            if case .saving = old, case .known = new {
                isSaved.wrappedValue = true
            } else {
                isSaved.wrappedValue = false
            }
        }
        .task(id: isSaved.wrappedValue) {
            guard isSaved.wrappedValue else { return }
            try? await Task.sleep(for: .seconds(2))
            isSaved.wrappedValue = false
        }
    }
}

extension SyncStore {
    /// The owner's switches as every screen shows them: the feed's, with a change waiting in the outbox applied. A
    /// change the server refused rolls back with it.
    var switches: ServerClient.Switches? { pending.switches(over: feed.switches) }
}
