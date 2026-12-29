import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Computer page row for Mac local speech models (`ui-proposals.html` screen 1, Gap 71).
struct SpeechModelsRow: View {
    let state: SettingsView.SpeechModelsState
    let open: () -> Void
    @Environment(LifeReachability.self) private var reachability

    var body: some View {
        switch state.state {
        case "needs_consent":
            HStack(spacing: Metrics.Spacing.m) {
                Glyph(.wave, size: Metrics.Spacing.xl)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block, style: .continuous))
                SettingsRowWords(title: "Speech", detail: "Off. Recordings wait.", isFlagged: false)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("Download", action: open)
                    .buttonStyle(.pill(.filled, size: .compact))
                    .fixedSize()
                    .disabled(reachability.isOutOfReach)
                    .accessibilityIdentifier("settings.speechModels.download")
            }
            .frame(minHeight: Metrics.tapTarget)
        case "downloading":
            SettingsRowButton(
                title: "Speech",
                detail: state.line ?? "Downloading speech models…",
                id: "settings.speechModels.row",
                zooming: { _ in open() }
            )
        case "failed":
            SettingsRowButton(
                title: "Speech",
                detail: state.reason ?? "Download failed",
                isFlagged: true,
                id: "settings.speechModels.row",
                zooming: { _ in open() }
            )
        case "ready":
            SettingsRowButton(
                title: "Speech",
                detail: "On",
                id: "settings.speechModels.row",
                zooming: { _ in open() }
            )
        default:
            EmptyView()
        }
    }
}

/// Consent, download progress, failure, and ready sheet for Mac local speech models (`ui-proposals.html` screen 1).
struct SpeechModelsSheet: View {
    let close: () -> Void
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(LifeReachability.self) private var reachability
    @State private var isStarting = false
    @State private var failure: String?

    private var state: SettingsView.SpeechModelsState? { settings.value?.speechModels }

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            SpeechLaptopGraphic()
                .padding(.top, Metrics.Spacing.s)
            if let state {
                content(for: state)
            } else {
                Text("Speech is ready")
                    .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                Button("Done", action: close).buttonStyle(.pill(.filled))
            }
            SettingsFailure(text: failure)
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .task(id: "\(state?.state ?? ""):\(isStarting)") {
            while !Task.isCancelled {
                await settingsActions.refreshSettings()
                guard state?.state == "downloading" || isStarting else { break }
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    @ViewBuilder private func content(for state: SettingsView.SpeechModelsState) -> some View {
        switch state.state {
        case "needs_consent":
            let isRecognitionOnly = state.mode == "recognition"
            Text(isRecognitionOnly ? "Recognize voices here?" : "Turn speech into text here?")
                .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text(
                isRecognitionOnly
                    ? "This Mac then knows who is speaking."
                    : "Your recordings are then written out on this Mac."
            )
            .font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: Metrics.Spacing.s) {
                factRow("Download", isRecognitionOnly ? "1.2 GB, once" : "3 GB, once")
                factRow("Free space needed", "\(state.requiredFreeGb ?? (isRecognitionOnly ? 3 : 6)) GB")
                factRow("Comes from", "Hugging Face, GitHub")
            }
            .padding(.vertical, Metrics.Spacing.xs)
            HStack(spacing: Metrics.Spacing.s) {
                Button("Not now", action: close)
                    .buttonStyle(.pill(.quiet))
                    .frame(maxWidth: .infinity)
                Button(isStarting ? "Starting…" : "Download") {
                    Task { await startDownload() }
                }
                .buttonStyle(.pill(.filled))
                .frame(maxWidth: .infinity)
                .disabled(isStarting || reachability.isOutOfReach)
            }
        case "downloading":
            let pct = max(0, min(100, state.percent ?? 0))
            let sizeText = Self.sizeLabel(from: state.line)
            Text("Downloading speech models")
                .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            VStack(spacing: Metrics.Spacing.s) {
                GeometryReader { proxy in
                    Capsule().fill(Palette.tint)
                        .overlay(alignment: .leading) {
                            Capsule().fill(Palette.fg)
                                .frame(width: max(8, proxy.size.width * CGFloat(pct) / 100))
                        }
                }
                .frame(height: 8)
                HStack {
                    Text(sizeText).font(.line).foregroundStyle(Palette.muted)
                    Spacer()
                    Text("\(pct)%").font(.line).foregroundStyle(Palette.muted).monospacedDigit()
                }
            }
            .padding(.top, Metrics.Spacing.xs)
            Text("You can close this. It carries on.")
                .font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            Button("Close", action: close).buttonStyle(.pill(.quiet))
        case "failed":
            let reason = state.reason ?? "The speech download didn’t finish."
            let isSpace = reason.localizedCaseInsensitiveContains("free ") || reason.contains("GB")
            Text(isSpace ? "Not enough space" : "Download failed")
                .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text(reason)
                .font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button("Close", action: close).buttonStyle(.pill(.quiet))
        default:
            Text("Speech is ready")
                .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text("New recordings are written out on this Mac.")
                .font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button("Done", action: close).buttonStyle(.pill(.filled))
        }
    }

    private func factRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).font(.body).foregroundStyle(Palette.muted)
            Spacer(minLength: Metrics.Spacing.m)
            Text(value).font(.bodyStrong).foregroundStyle(Palette.fg).multilineTextAlignment(.trailing)
        }
    }

    private func startDownload() async {
        guard let setting = settings.value?.setting("voice.speechModelsConsent") else {
            failure = "Your computer isn’t ready for this setting yet."
            return
        }
        isStarting = true
        failure = nil
        let save = await settingsActions.changeSetting(setting, to: .bool(true), confirmed: true)
        if let refusal = save.refusal {
            failure = refusal
            isStarting = false
            return
        }
        await settingsActions.refreshSettings()
        isStarting = false
    }

    /// Extracts `"1.2 of 1.8 GB"` from `"Downloading speech models… 1.2 of 1.8 GB (67%)"`.
    static func sizeLabel(from line: String?) -> String {
        guard let line else { return "Preparing…" }
        let stripped = line.replacingOccurrences(of: "Downloading speech models… ", with: "")
        if let paren = stripped.range(of: " (") {
            return String(stripped[..<paren.lowerBound])
        }
        return stripped
    }
}

/// Minimal laptop graphic with waveform and AI lines matching `ui-proposals.html`.
private struct SpeechLaptopGraphic: View {
    private let bars: [CGFloat] = [18, 40, 62, 30, 52, 24]
    private let lines: [CGFloat] = [1.0, 0.8, 0.92, 0.55]

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: Metrics.Spacing.s) {
                HStack(spacing: 4) {
                    ForEach(Array(bars.enumerated()), id: \.offset) { _, h in
                        Capsule().fill(Palette.fg).frame(width: 4, height: h)
                    }
                }
                VStack(alignment: .leading, spacing: 7) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, frac in
                        GeometryReader { geo in
                            Capsule().fill(Palette.ai).frame(width: geo.size.width * frac, height: 5)
                        }
                        .frame(height: 5)
                    }
                }
                .padding(.leading, Metrics.Spacing.xs)
            }
            .padding(.horizontal, 14)
            .frame(width: 176, height: 108)
            .background(Palette.bg)
            .clipShape(.rect(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Palette.muted.opacity(0.45), lineWidth: 6)
            )
            RoundedRectangle(cornerRadius: 5, style: .continuous)
                .fill(Palette.muted.opacity(0.45))
                .frame(width: 204, height: 9)
        }
        .accessibilityHidden(true)
    }
}
