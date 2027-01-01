import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// "Move to a new phone": this phone shows the code that pairs the new one, after its own check that it's him. The code
/// lives in this view alone, and goes as he leaves the app.
struct NewPhoneSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.scenePhase) private var scenePhase
    @State private var link: String?
    @State private var ends: Date?
    @State private var now = Date.now
    @State private var isAsking = false
    @State private var failure: String?
    /// He left the app, a code still on its way included. State, so the task below reads it as it is then.
    @State private var hasLeft = false

    private struct Watch: Equatable {
        let ends: Date?
        let isActive: Bool
    }

    var body: some View {
        let stage = NewPhoneStage(view: settings.value, codeEnds: ends, isShowing: link != nil, now: now)
        // Covered in the app switcher's picture too.
        NewPhoneLook(
            stage: stage, link: scenePhase == .active ? link : nil, ends: ends, now: life.now, isBusy: isAsking,
            failure: failure
        ) { stage.state == .paired ? close() : show() }
        .onChange(of: stage.state) { _, state in
            if state != .code { link = nil }
            if state == .paired { Haptics.play(.success) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { (link, hasLeft) = (nil, true) }
            if phase == .active { hasLeft = false }
        }
        .task(id: Watch(ends: ends, isActive: scenePhase == .active)) {
            if scenePhase == .active, ends != nil { await watch() }
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
    }

    private func show() {
        guard !isAsking else { return }
        (isAsking, failure) = (true, nil)
        Task {
            let asked = await life.makeNewPhoneCode()
            now = life.now()
            if let code = asked.code { (link, ends) = (hasLeft ? nil : code.link, code.expiresAt) }
            (isAsking, failure) = (false, asked.failure)
        }
    }

    /// Reads again while the code works, and once as it ends.
    private func watch() async {
        while !Task.isCancelled {
            await life.refreshSettings()
            now = life.now()
            guard let ends, now < ends,
                ![.paired, .replaced, .wrongTries].contains(
                    NewPhoneStage(view: settings.value, codeEnds: ends, isShowing: true, now: now).state)
            else { return }
            do { try await Task.sleep(for: .seconds(min(3, max(1, ends.timeIntervalSince(now))))) } catch { return }
        }
    }
}

/// How it looks, whatever it waits for. The picture's room never changes, so nothing under it moves as the code comes.
private struct NewPhoneLook: View {
    let stage: NewPhoneStage
    let link: String?
    let ends: Date?
    /// Read each second for the bar under the code.
    let now: () -> Date
    var isBusy = false
    var failure: String?
    let act: () -> Void

    var body: some View {
        SetupStage(
            title: stage.title, lead: stage.lead, failure: failure, button: stage.button, isBusy: isBusy,
            id: "phone.move.act", act: act
        ) {
            ZStack {
                if stage.state == .code {
                    VStack(spacing: Metrics.Spacing.m) {
                        ZStack {
                            if let link { QRImage(text: link) }
                        }
                        .frame(maxHeight: .infinity)
                        if let ends { countdown(ends) }
                    }
                    .privacySensitive()
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Pairing code for your new phone")
                    .transition(.opacity)
                } else {
                    HStack(spacing: Metrics.Spacing.l) {
                        HandsetPicture()
                        ConnectLine(link: stage.state == .paired ? .joined : .apart)
                            .frame(width: Metrics.Settings.connectLine)
                        HandsetPicture()
                    }
                    .padding(.vertical, Metrics.Spacing.xl)
                    .transition(.opacity)
                }
            }
            .frame(height: Metrics.newPhoneCode)
            .frame(maxWidth: .infinity)
        }
        .motion(Motion.standard, value: stage)
    }

    private func countdown(_ ends: Date) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let share: CGFloat = min(1, max(0, ends.timeIntervalSince(now()) / ConnectAppStage.codeSeconds))
            Capsule().fill(Palette.fg).scaleEffect(x: share, anchor: .leading)
        }
        .frame(width: Metrics.payCode, height: Metrics.Spacing.xs)
    }
}

#if DEBUG
    /// Each state over a made-up code, as long as a real one.
    struct NewPhoneSample: View {
        private static let now = Date(timeIntervalSince1970: 1_800_000_000)
        let ends: TimeInterval?
        var said = ""

        var body: some View {
            let view = madeUp {
                try SettingsView.parsed(#"{"sections":[],"settings":[],"pairedApps":[]\#(said)}"#)
            }
            let ends = ends.map(Self.now.addingTimeInterval)
            ScrollView {
                NewPhoneLook(
                    stage: NewPhoneStage(view: view, codeEnds: ends, isShowing: true, now: Self.now),
                    link: "life://pair?made-up=" + String(repeating: "made-up-", count: 45), ends: ends,
                    now: { Self.now }
                ) { /* made up */  }
                .padding(Metrics.gutter)
            }
            .background(Palette.raised)
        }
    }

    #Preview("New phone: start") { NewPhoneSample(ends: nil) }
    #Preview("New phone: code, dark") { NewPhoneSample(ends: 200).preferredColorScheme(.dark) }
    #Preview("New phone: ran out") { NewPhoneSample(ends: -1) }
    #Preview("New phone: paired") {
        NewPhoneSample(ends: 200, said: #","usedPairingExpiresAt":"2027-01-15T08:03:20Z""#)
    }
    #Preview("New phone: code, large text") { NewPhoneSample(ends: 200).dynamicTypeSize(.accessibility3) }
#endif
