import LifeConnector
import LifeUI
import SwiftUI

/// Where a row's value stands, and the tap rule every control follows: loading, then a green result, or a clear
/// failure. A value the server holds is never shown as known before it said; the other rows are always `known`.
/// `done` is view state, its word ("Saved", "Allowed") shown 2 s after the tap went through (`tap`).
enum RowState: Equatable {
    case known, asking, saving
    case done(String)
    /// The change did not go: the control is back on the old value, the line says why.
    case refused(String)

    static let saved = RowState.done("Saved")

    /// A tap: `saving` while `work` runs, then what it ends on, a `done` word for 2 s or a `refused` reason.
    @MainActor static func tap(_ state: Binding<RowState>, _ work: () async -> RowState) async {
        // A second tap while the first runs is the same tap.
        guard state.wrappedValue != .saving else { return }
        state.wrappedValue = .saving
        let end = await work()
        state.wrappedValue = end
        guard case .done = end else { return }
        try? await Task.sleep(for: .seconds(2))
        if state.wrappedValue == end { state.wrappedValue = .known }
    }
}
