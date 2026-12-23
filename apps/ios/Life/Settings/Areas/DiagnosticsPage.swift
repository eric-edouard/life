import LifeNavigation
import LifeUI
import SwiftUI

/// What works on this phone and between it and the computer.
struct DiagnosticsPage: View {
    var body: some View {
        SettingsPageScaffold(title: "Diagnostics", ask: .home) { DiagnosticsView() }
            .notesOpening(.diagnostics)
    }
}

/// The readings, what needs checking first, then the two things to do with them.
struct DiagnosticsReadings: View {
    let readings: [(title: String, mark: StateMark)]
    let version: String
    var isChecking = false
    var isCopied = false
    let run: () -> Void
    let copy: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            let flagged = readings.filter { $0.mark.glyph == .flag }
            ForEach(flagged + readings.filter { $0.mark.glyph != .flag }, id: \.title) { reading in
                SettingsFactRow(
                    title: reading.title, detail: reading.mark.word, isFlagged: reading.mark.glyph == .flag)
            }
            SettingsFactRow(title: "Version", detail: version)
            VStack(spacing: Metrics.Spacing.m) {
                Button("Run all checks", action: run).buttonStyle(.pill(.filled, isBusy: isChecking))
                Button(isCopied ? GlanceCopy.copied : "Copy report", action: copy).buttonStyle(.pill(.quiet))
            }
            .padding(.top, Metrics.Spacing.m)
        }
    }
}

#if DEBUG
    #Preview("Diagnostics: calm, one failing, nothing known") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xxl) {
                DiagnosticsReadings(
                    readings: [
                        ("Life answers", StateMark(glyph: .ok, word: "Works")),
                        ("Pendant connection", StateMark(glyph: .ok, word: "Connected")),
                    ], version: "Build 1.0 (20260101.0900) · iOS 27.2", run: { /* made up */  },
                    copy: { /* made up */  })
                DiagnosticsReadings(
                    readings: [
                        ("Life answers", StateMark(glyph: .ok, word: "Works")),
                        ("Uploads", StateMark(glyph: .flag, word: "Failing")),
                        ("Audio waiting on the phone", StateMark(glyph: .off, word: "Unknown")),
                    ], version: "Build 1.0", isChecking: true, isCopied: true, run: { /* made up */  },
                    copy: { /* made up */  })
                DiagnosticsReadings(
                    readings: [], version: "Build 1.0", run: { /* made up */  }, copy: { /* made up */  })
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
