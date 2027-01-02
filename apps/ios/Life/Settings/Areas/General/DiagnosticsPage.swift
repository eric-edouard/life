import LifeNavigation
import LifeSettingsMeta
import LifeUI
import SwiftUI

/// What works on this phone and between it, the computer and the pendant.
struct DiagnosticsPage: View {
    var body: some View {
        DiagnosticsView().notesOpening(.diagnostics)
    }
}

/// How one thing reaches the next.
enum DiagnosticsLink: Equatable {
    case up, down
    /// Not connected now, or not known yet, which is no fault.
    case resting
}

/// The three and what joins them, the readings with what needs checking first, then the two things to do with them.
struct DiagnosticsLook: View {
    let readings: [(title: String, mark: StateMark)]
    /// Every reading is fine; nil while one can't say.
    let isAllWell: Bool
    let computer: DiagnosticsLink
    /// Nil: this phone knows no pendant.
    let pendant: DiagnosticsLink?
    /// The phone holds the pendant, whatever its audio does after that.
    var isPendantConnected = false
    let version: String
    var isChecking = false
    var isCopied = false
    var diagnosis: ProviderDiagnosis?
    var openDiagnosis: ((ProviderDiagnosis) -> Void)?
    let run: () -> Void
    let copy: () -> Void
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        PicturePage(title: "Diagnostics", subtitle: subtitle) {
            DiagnosticsChain(
                computer: computer, pendant: pendant, isPendantConnected: isPendantConnected, isChecking: isChecking)
        } choices: {
            let flagged = readings.filter { $0.mark.glyph == .flag }
            LazyVGrid(
                columns: Array(
                    repeating: GridItem(.flexible(), spacing: Metrics.Spacing.m, alignment: .topLeading),
                    count: size.isAccessibilitySize ? 1 : 2),
                alignment: .leading, spacing: Metrics.Spacing.l
            ) {
                ForEach(flagged + readings.filter { $0.mark.glyph != .flag }, id: \.title, content: reading)
            }
            if let diagnosis, let openDiagnosis {
                ProviderFailureDiagnosisCard(
                    diagnosis: diagnosis,
                    showsAction: diagnosis.settingsSlug != "diagnostics",
                    open: openDiagnosis
                )
                .padding(.top, Metrics.Spacing.l)
            }
            VStack(spacing: Metrics.Spacing.row) {
                Button(isChecking ? "Checking each part" : "Run all checks", action: run)
                    .buttonStyle(.pill(.filled, isBusy: isChecking)).disabled(isChecking)
                Button(isCopied ? "Report copied" : "Copy report", action: copy).buttonStyle(.pill(.quiet))
            }
            .padding(.top, Metrics.Spacing.xl)
            SettingsAside(text: version)
        }
    }

    private var subtitle: String? {
        readings.isEmpty ? "No readings yet." : isAllWell && !isChecking ? "Everything works." : nil
    }

    private func reading(_ reading: (title: String, mark: StateMark)) -> some View {
        let isFlagged = reading.mark.glyph == .flag
        return VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            Text(reading.title).font(.line).foregroundStyle(Palette.muted)
            Text(reading.mark.word).font(.header).foregroundStyle(isFlagged ? Palette.flag : Palette.fg)
                .contentTransition(.opacity)
            if isFlagged { Text("Needs attention").font(.line).foregroundStyle(Palette.flag) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .motion(Motion.standard, value: reading.mark.word)
        .accessibilityElement(children: .combine)
    }
}

/// Phone, computer, pendant, and where the line breaks.
private struct DiagnosticsChain: View {
    let computer: DiagnosticsLink
    let pendant: DiagnosticsLink?
    let isPendantConnected: Bool
    let isChecking: Bool

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                thing("Phone") { HandsetPicture() }
                DiagnosticsLinkLine(link: computer, isChecking: isChecking)
                thing("Computer") { LaptopPicture().frame(width: Metrics.Settings.chainLaptop) }
                if let pendant {
                    DiagnosticsLinkLine(link: pendant, isChecking: isChecking)
                    thing("Pendant") { PendantPicture(light: isPendantConnected ? 0.75 : 0) }
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            Balanced {
                Text(caption).font(.line).foregroundStyle(computer == .down ? Palette.flag : Palette.muted)
                    .multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, Metrics.Spacing.s)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityAddTraits(.isImage)
    }

    private var caption: String {
        switch computer {
        case .up: "This \(DestinationCopy.phone) reaches your computer"
        case .down: "This \(DestinationCopy.phone) can’t reach your computer"
        case .resting: "Checking your computer"
        }
    }

    private var spoken: String {
        let worn =
            switch pendant {
            case .up: "Your pendant is connected."
            // Only a silent voice service breaks this line.
            case .down:
                "Your pendant is \(isPendantConnected ? "" : "not ")connected. The voice service isn’t answering."
            case .resting: "Your pendant isn’t connected now."
            case nil: ""
            }
        return "\(caption). \(worn)"
    }

    private func thing<Picture: View>(_ name: String, @ViewBuilder picture: () -> Picture) -> some View {
        VStack(spacing: Metrics.Spacing.s) {
            picture().frame(height: Metrics.Settings.chainThing, alignment: .bottom)
            Text(name).font(.lineStrong).foregroundStyle(Palette.fg).fixedSize()
        }
    }
}

private struct DiagnosticsLinkLine: View {
    let link: DiagnosticsLink
    let isChecking: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        line.frame(width: Metrics.Settings.chainLink, height: Metrics.Spacing.xs)
            .phaseAnimator(isChecking && !reduceMotion ? [1, 0.2] : [1]) { line, level in
                line.opacity(level)
            } animation: { _ in
                .easeInOut(duration: 0.5)
            }
            .frame(height: Metrics.Settings.chainThing)
    }

    @ViewBuilder private var line: some View {
        if link == .up {
            Capsule().fill(Palette.ok)
        } else {
            let color = link == .down ? Palette.flag : Palette.faint
            HStack(spacing: Metrics.Spacing.m) {
                Capsule().fill(color)
                Capsule().fill(color)
            }
        }
    }
}

#if DEBUG
    private struct DiagnosticsSample: View {
        var readings: [(title: String, mark: StateMark)] = [
            ("Life answers", StateMark(glyph: .ok, word: "Works")),
            ("Voice service", StateMark(glyph: .ok, word: "Works")),
            ("Pendant connection", StateMark(glyph: .ok, word: "Connected")),
            ("Audio waiting on the \(DestinationCopy.phone)", StateMark(glyph: .off, word: "None")),
        ]
        var isAllWell = true
        var computer = DiagnosticsLink.up
        var pendant: DiagnosticsLink? = .up
        var isChecking = false
        var diagnosis: ProviderDiagnosis?

        var body: some View {
            DiagnosticsLook(
                readings: readings, isAllWell: isAllWell, computer: computer, pendant: pendant,
                isPendantConnected: pendant == .up, version: "Build 1.0 (20260101.0900) · iOS 27.2",
                isChecking: isChecking, diagnosis: diagnosis,
                openDiagnosis: diagnosis == nil ? nil : { _ in /* made up */ },
                run: { /* made up */  },
                copy: { /* made up */  }
            )
            .areaPreview()
        }

        static let broken: [(title: String, mark: StateMark)] = [
            ("Pendant connection", StateMark(glyph: .off, word: "Not connected")),
            ("Life answers", StateMark(glyph: .flag, word: "No answer")),
            ("AI providers", StateMark(glyph: .flag, word: "Used up")),
            ("Uploads", StateMark(glyph: .flag, word: "Failing")),
        ]
    }

    #Preview("Diagnostics: everything works") { DiagnosticsSample() }
    #Preview("Diagnostics: broken, dark") {
        DiagnosticsSample(
            readings: DiagnosticsSample.broken, isAllWell: false, computer: .down, pendant: .resting,
            diagnosis: ProviderDiagnosis(
                summary: "Claude hit its usage limit. Switch to another AI account or check when it resets.",
                settingsSlug: "ai-usage",
                actionLabel: "Open AI usage",
                source: .appleFoundationModel
            )
        ).preferredColorScheme(.dark)
    }
    #Preview("Diagnostics: checking") { DiagnosticsSample(isAllWell: false, isChecking: true) }
    #Preview("Diagnostics: no pendant") { DiagnosticsSample(pendant: nil) }
    #Preview("Diagnostics: nothing read") { DiagnosticsSample(readings: [], isAllWell: false) }
    #Preview("Diagnostics: largest text") {
        DiagnosticsSample(readings: DiagnosticsSample.broken, isAllWell: false, computer: .down)
            .dynamicTypeSize(.accessibility5)
    }
#endif
