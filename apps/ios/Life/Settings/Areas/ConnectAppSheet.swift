import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// "Connect an app" as a sheet.
struct ConnectAppSheet: View {
    let close: () -> Void

    var body: some View {
        ConnectAppFlow(done: close)
            .sheetScroll { SheetHeader(close: close) }
            .fittedSheet()
    }
}

/// Connecting an app from start to end: an address, a code, and the moment the app used it. The code lives in this view
/// alone, and goes with it.
struct ConnectAppFlow: View {
    let done: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @State private var code: MintedPairingCode?
    @State private var now = Date.now
    @State private var isAsking = false
    @State private var failure: String?

    private struct Watch: Equatable {
        let ends: Date?
        let isActive: Bool
    }

    var body: some View {
        if let stage {
            ConnectAppLook(
                stage: stage, address: settings.value?.connectorAddress, code: code, now: life.now, isBusy: isAsking,
                failure: failure
            ) { act(stage) }
            .disabled(life.isOutOfReach && stage.state != .connected)
            .onChange(of: stage.state) { _, state in
                if state == .connected { Haptics.play(.success) }
            }
            .task(id: Watch(ends: code?.expiresAt, isActive: scenePhase == .active)) {
                if scenePhase == .active, code != nil { await watch() }
            }
        } else {
            ReadWait(state: settings[""])
        }
    }

    private var stage: ConnectAppStage? {
        settings.value.map {
            ConnectAppStage(view: $0, codeEnds: code?.expiresAt, now: now, isOutOfReach: life.isOutOfReach)
        }
    }

    private func act(_ stage: ConnectAppStage) {
        switch stage.state {
        case .noAddress: door.open(.setupStep(.init(id: "reach", isRepair: false)))
        case .connected:
            // The app asks for its tokens just after the code: the list behind then shows it.
            Task { await life.refreshSettings() }
            done()
        case .start, .code, .ranOut, .replaced, .wrongTries: getCode()
        }
    }

    private func getCode() {
        guard !isAsking else { return }
        (isAsking, failure) = (true, nil)
        Task {
            let asked = await life.mintPairingCode()
            now = life.now()
            if let new = asked.code { code = new }
            (isAsking, failure) = (false, asked.failure)
        }
    }

    /// Reads again while the code waits: he may be in the other app meanwhile, so coming back reads at once.
    private func watch() async {
        while !Task.isCancelled {
            await life.refreshSettings()
            now = life.now()
            guard stage?.isWaiting == true, let ends = code?.expiresAt else { return }
            let left = max(1, ends.timeIntervalSince(now))
            do { try await Task.sleep(for: .seconds(min(3, left))) } catch { return }
        }
    }
}

/// How connecting an app looks, whatever it waits for.
struct ConnectAppLook: View {
    let stage: ConnectAppStage
    let address: URL?
    let code: MintedPairingCode?
    /// The computer's time, read each second for the bar under the code.
    let now: () -> Date
    var isBusy = false
    var failure: String?
    let act: () -> Void

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            SetupStage(
                title: stage.title, lead: stage.lead, lines: stage.lines, failure: isCode ? nil : failure,
                button: isCode ? nil : stage.button, isBusy: isBusy, id: AID.pairingCodeMint, act: act
            ) {
                ConnectPicture(things: [(.claude, "Claude"), (.chatgpt, "ChatGPT")], link: stage.link)
            }
            if isCode {
                if let address { addressLine(address) }
                if let code { codeLine(code) }
                SettingsFailure(text: failure)
                Button(stage.button, action: act)
                    .buttonStyle(.pill(.quiet, isBusy: isBusy)).disabled(isBusy)
                    .accessibilityIdentifier(AID.pairingCodeMint)
                SettingsNoteLine(text: "Works once, for 5 minutes. This page notices when it’s used.")
            }
        }
        .motion(Motion.standard, value: stage)
    }

    private var isCode: Bool { stage.state == .code }

    private func addressLine(_ address: URL) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text(address.absoluteString).font(.bodyStrong).foregroundStyle(Palette.fg)
                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            CopyButton(text: address.absoluteString, label: "Copy address")
        }
        .padding(.leading, Metrics.Spacing.l)
        .padding(.trailing, Metrics.Spacing.xs)
        .padding(.vertical, Metrics.Spacing.xs)
        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
    }

    private func codeLine(_ code: MintedPairingCode) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            // The copy button's room on the other side, so the code stays in the middle.
            Color.clear.frame(width: Metrics.tapTarget, height: Metrics.Spacing.hairlineGap)
            Text(verbatim: "\(code.code.prefix(3)) \(code.code.dropFirst(3))")
                .font(.settingsState).foregroundStyle(Palette.fg)
                .lineLimit(1).minimumScaleFactor(0.5)
                .padding(.bottom, Metrics.Spacing.m)
                .overlay(alignment: .bottom) { countdown(code) }
                .accessibilityLabel("Code")
                .accessibilityValue(code.code.map(String.init).joined(separator: ", "))
                .accessibilityIdentifier(AID.pairingCodeValue)
                .frame(maxWidth: .infinity)
            // Gone from the clipboard with the code, by this phone's own clock.
            CopyButton(
                text: code.code, label: "Copy code",
                expiresAt: Date.now.addingTimeInterval(code.expiresAt.timeIntervalSince(now())))
        }
        .privacySensitive()
    }

    private func countdown(_ code: MintedPairingCode) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let left = code.expiresAt.timeIntervalSince(now())
            let share: CGFloat = min(1, max(0, left / ConnectAppStage.codeSeconds))
            Capsule().fill(Palette.fg).scaleEffect(x: share, anchor: .leading)
        }
        .frame(height: Metrics.Spacing.xs)
        .accessibilityHidden(true)
    }
}

#if DEBUG
    /// Every state but the code itself: a code is never written down, so its place shows none.
    private struct ConnectAppStates: View {
        private static let now = Date(timeIntervalSince1970: 1_800_000_000)
        let address: Bool
        let ends: Double?
        /// What his computer says became of the code, by when it ends.
        var said = ""

        var body: some View {
            let place = address ? #","connectorAddress":"https://life.example.com/mcp""# : ""
            let view = madeUp {
                try SettingsView.parsed(
                    #"{"sections":[],"settings":[],"pairedApps":[]\#(place)\#(said)}"#)
            }
            ScrollView {
                ConnectAppLook(
                    stage: ConnectAppStage(
                        view: view, codeEnds: ends.map(Self.now.addingTimeInterval), now: Self.now,
                        isOutOfReach: false),
                    address: view.connectorAddress, code: nil, now: { Self.now }
                ) { /* made up */  }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }
    }

    #Preview("Connect: no address") { ConnectAppStates(address: false, ends: nil) }
    #Preview("Connect: start") { ConnectAppStates(address: true, ends: nil) }
    #Preview("Connect: code, its place empty") { ConnectAppStates(address: true, ends: 200) }
    #Preview("Connect: ran out, dark") { ConnectAppStates(address: true, ends: -1).preferredColorScheme(.dark) }
    #Preview("Connect: connected") {
        ConnectAppStates(
            address: true, ends: 200, said: #","usedPairingExpiresAt":"2027-01-15T08:03:20Z""#)
    }
    #Preview("Connect: too many wrong tries") {
        ConnectAppStates(
            address: true, ends: 200, said: #","lockedPairingExpiresAt":"2027-01-15T08:03:20Z""#)
    }
    #Preview("Connect: start, large text") {
        ConnectAppStates(address: true, ends: nil).dynamicTypeSize(.accessibility3)
    }
#endif
