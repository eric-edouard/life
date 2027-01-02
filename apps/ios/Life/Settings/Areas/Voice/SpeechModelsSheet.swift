import FieldDictation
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
                detail: state.reason ?? "Not ready",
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
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isStarting = false
    /// A first read ended, whatever came of it.
    @State private var hasAsked = false
    @State private var failure: String?

    private var state: SettingsView.SpeechModelsState? { settings.value?.speechModels }

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            SpeechLaptopGraphic()
                .padding(.top, Metrics.Spacing.s)
            if let state {
                content(for: state)
            } else if hasAsked {
                unread
            } else {
                Spinner()
            }
            SettingsFailure(text: failure)
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .task(id: "\(state?.state ?? ""):\(isStarting)") {
            await pollWhileDownloading()
        }
    }

    private func pollWhileDownloading() async {
        while !Task.isCancelled {
            await settingsActions.refreshSettings()
            hasAsked = true
            guard state?.state == "downloading" || isStarting else { break }
            do {
                try await Task.sleep(for: .seconds(2))
            } catch {
                break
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
                    ? "Your computer then knows who is speaking."
                    : "Your recordings are then written out on your computer."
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
                ZStack(alignment: .leading) {
                    Capsule().fill(Palette.tint)
                    Capsule().fill(Palette.fg)
                        .scaleEffect(x: max(0.04, CGFloat(pct) / 100), y: 1, anchor: .leading)
                }
                .aspectRatio(36, contentMode: .fit)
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
            words("Speech isn’t ready", state.reason ?? "Your computer didn’t say why.")
            switch SpeechFailureStep(settings.value) {
            case .tryAgain:
                closeOr(isStarting ? "Starting…" : "Try again") { Task { await startDownload() } }
            case .checkAgain:
                closeOr(isStarting ? "Checking…" : "Check again") { Task { await checkAgain() } }
            case .setUp(let isRepair):
                closeOr("Set up") {
                    door.open(.settings(.setupStep(.init(id: "transcription", isRepair: isRepair))), zoom: .system)
                }
            }
        case "ready":
            words("Speech is ready", "New recordings are written out on your computer.")
            Button("Done", action: close).buttonStyle(.pill(.filled))
        case "off":
            words("Voice recognition is off", "Life doesn’t tell who is speaking.")
            Button("Close", action: close).buttonStyle(.pill(.quiet))
        default: unread
        }
    }

    /// Nothing was read of it: neither ready nor failed.
    @ViewBuilder private var unread: some View {
        words("Couldn’t check speech", "Life doesn’t know how it stands on your computer.")
        closeOr(isStarting ? "Checking…" : "Check again") { Task { await checkAgain() } }
    }

    @ViewBuilder private func words(_ title: String, _ detail: String) -> some View {
        Text(title)
            .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
            .accessibilityAddTraits(.isHeader)
        Text(detail)
            .font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func closeOr(_ title: String, act: @escaping () -> Void) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Button("Close", action: close)
                .buttonStyle(.pill(.quiet))
                .frame(maxWidth: .infinity)
            Button(title, action: act)
                .buttonStyle(.pill(.filled))
                .frame(maxWidth: .infinity)
                .disabled(isStarting || reachability.isOutOfReach)
        }
    }

    private func factRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).font(.body).foregroundStyle(Palette.muted)
            Spacer(minLength: Metrics.Spacing.m)
            Text(value).font(.bodyStrong).foregroundStyle(Palette.fg).multilineTextAlignment(.trailing)
        }
    }

    private func checkAgain() async {
        guard !isStarting else { return }
        (isStarting, failure) = (true, nil)
        if await !settingsActions.rereadSettings() { failure = "Your computer didn’t answer. Try again." }
        isStarting = false
    }

    private func startDownload() async {
        guard !isStarting else { return }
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

/// Minimal waveform graphic matching `ui-proposals.html`.
private struct SpeechLaptopGraphic: View {
    var body: some View {
        Glyph(.wave, size: Metrics.Spacing.xxl)
            .foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.xl)
            .padding(.vertical, Metrics.Spacing.l)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block, style: .continuous))
            .accessibilityHidden(true)
    }
}
