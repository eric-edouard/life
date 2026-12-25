import Incidents
import LifeWire
import SwiftUI
import WidgetKit

/// Control Center (and Action button) toggle. Its value is the Pendant's reported state; while a request waits for
/// the Pendant it says so instead of pretending the change happened. When no pendant is paired, tapping opens the add
/// pendant screen.
struct RecordingControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "RecordingControl", provider: Provider()) { value in
            if value.pendantState == .paired {
                ControlWidgetToggle(isOn: value.isOn, action: SetRecordingIntent()) {
                    Label(GlanceCopy.pendantRecording, systemImage: value.symbol)
                } valueLabel: { _ in
                    Label(value.label, systemImage: value.symbol)
                }
                .tint(Palette.flag)
            } else {
                ControlWidgetButton(action: OpenPairPendantIntent()) {
                    Label(value.label, systemImage: value.symbol)
                }
            }
        }
        .displayName(LocalizedStringResource(stringLiteral: GlanceCopy.pendantRecording))
        .description("Shows and toggles recording on your Pendant.")
    }

    nonisolated struct Value {
        var isOn: Bool
        var label: String
        var symbol: String
        var pendantState: PendantState = .paired
    }

    nonisolated struct Provider: ControlValueProvider {
        var previewValue: Value { Value(isOn: true, label: GlanceCopy.recording, symbol: "record.circle.fill") }

        func currentValue() async throws -> Value {
            let pendantState = PendantState.load()
            switch pendantState {
            case .undecided:
                return Value(isOn: false, label: "Pair a pendant", symbol: "plus.circle", pendantState: .undecided)
            case .absent:
                return Value(isOn: false, label: "No pendant", symbol: "circle.dashed", pendantState: .absent)
            case .paired:
                let now = Date.now
                let snapshot = PendantSnapshot.load() ?? PendantSnapshot(link: .notConnected)
                // On for a last-known recording, as the app's Pause button offers then, so a tap pauses; the label
                // and symbol say how much is known.
                let isOn =
                    snapshot.pendingRequest(now: now).map { $0 == .resume }
                    ?? (snapshot.recording(now: now).microphone == .recording)
                return Value(
                    isOn: isOn, label: snapshot.headline(now: now), symbol: snapshot.symbol(now: now),
                    pendantState: .paired)
            }
        }
    }
}
