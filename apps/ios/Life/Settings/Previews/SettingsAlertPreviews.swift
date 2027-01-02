import LifeSettingsMeta

#if DEBUG
    import LifeNavigation
    import LifeSettingsMeta
    import LifeReadState
    import LifeUI
    import LifeWire
    import SwiftUI
    import Wire

    private let soon = Date.now.addingTimeInterval(3 * 60 * 60)

    /// Every red card, in the order they come, then setup's.
    private struct AlertsPreview: View {
        var alerts: [SettingsAlert] = [
            .offline, .outOfReach, .memoryAIStopped(.usedUp(name: "Claude", until: soon)),
            .memoryAIStopped(.signedOut(name: "Claude")), .accessGone, .backupStopped,
            .signedOut(source: "whatsapp", name: "WhatsApp"), .pendantFull,
            .stepStopped(id: "power", name: "Never sleep", about: nil),
        ]

        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.l) {
                    ForEach(alerts) { SettingsAlertCard(alert: $0) }
                    SettingsSetupCard(setup: SetupPreview.some)
                    SettingsSetupCard(setup: SetupProgress(done: 0, left: SetupPreview.steps))
                    SettingsRestRow(alerts: [.backupStopped, .pendantFull], setup: SetupPreview.some)
                    SettingsRestRow(alerts: [], setup: SetupPreview.some)
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
            .areaPreview()
        }
    }

    private enum SetupPreview {
        static let steps = [
            ("backup", "Backup", "An encrypted copy of your memory, if your computer breaks"),
            ("power", "Never sleep", "Life works at night, even with the lid closed"),
            ("google", "Google sign-in", "Life knows your mail and your calendar"),
        ].map { ListedSetupStep(id: $0.0, label: $0.1, gain: $0.2, macStep: $0.0) }
        static let some = SetupProgress(done: 9, left: steps)
    }

    /// The first screen over a made-up read, signed in nowhere.
    private struct HomePreview: View {
        @State private var life: LifeStore
        private let capture = CaptureStore.preview(.healthyRecording)
        private let isWaitingOpen: Bool

        init(backup: String = "done", power: String = "done", isSignedOut: Bool = false, isWaitingOpen: Bool = false) {
            self.isWaitingOpen = isWaitingOpen
            let life = LifeStore(path: NetworkPath())
            let step = { (id: String, name: String, status: String) in
                #"{"id":"\#(id)","label":"\#(name)","section":"host","status":"\#(status)","canOpen":true}"#
            }
            let setup = { (id: String, label: String, gain: String, state: String) in
                #"{"id":"\#(id)","label":"\#(label)","gain":"\#(gain)","by":"computer","state":"\#(state)","isSkippable":true,"macStep":"\#(id)"}"#
            }
            let settings = """
                {"sections":[],"settings":[
                 {"key":"host.neverSleep","label":"Never sleep","section":"host","value":true,"isChanged":false},
                 {"key":"backup","label":"Backup","section":"host","value":\(backup == "broken"),"isChanged":false},
                 {"key":"sources","label":"Sources","section":"sources","value":["whatsapp"],"isChanged":false}],
                 "macSteps":[\(step("ai", "Memory sign-in", "done")),\(step("google", "Google sign-in", "done")),
                             \(step("power", "Never sleep setup", power)),\(step("backup", "Backup setup", backup))],
                 "setupSteps":[\(setup("ai", "Memory AI", "Life builds your memory", "done")),
                               \(setup("power", "Never sleep", "Life works at night, even with the lid closed", power)),
                               \(setup("backup", "Backup", "An encrypted copy of your memory, if your computer breaks", backup))]}
                """
            let integrations = """
                [{"id":"network:whatsapp","name":"WhatsApp","icon":"whatsapp","privacy":"","group":"messaging",
                  "requirements":[],"state":"\(isSignedOut ? "waiting_on_user" : "working")","holds":"12 messages",
                  "needsSignIn":\(isSignedOut),"canReconnectFromPhone":true}]
                """
            let decoder = JSONDecoder.wire
            life.settings.apply(
                .succeeded(madeUp { try decoder.decode(SettingsView.self, from: Data(settings.utf8)) }, .now))
            life.integrations.apply(
                .succeeded(madeUp { try decoder.decode(IntegrationList.self, from: Data(integrations.utf8)) }, .now))
            _life = State(initialValue: life)
        }

        var body: some View {
            Group {
                if isWaitingOpen { SettingsWaitingSheet { /* made up */  } } else { SettingsHome().inPreviewStack() }
            }
            .stores(in: life).environment(life).environment(OutsideThreadDoor()).environment(capture)
        }
    }

    /// A step with no stage of its own, in every state.
    private struct StepsPreview: View {
        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xxl) {
                    ForEach(["needed", "waiting", "broken", "done", "unknown"], id: \.self) { status in
                        look(status)
                    }
                    look("needed", isOutOfReach: true)
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.raised)
        }

        private func look(_ status: String, isOutOfReach: Bool = false) -> some View {
            let text = """
                {"sections":[],"settings":[],"macSteps":[{"id":"permission:full_disk_access","label":"Full Disk Access",
                 "section":"host","status":"\(status)","canOpen":true}]}
                """
            let view = madeUp { try JSONDecoder.wire.decode(SettingsView.self, from: Data(text.utf8)) }
            return ComputerStepLook(
                stage: ComputerStepStage("permission:full_disk_access", view: view, isOutOfReach: isOutOfReach)
            ) { /* made up */  }
        }
    }

    /// From a refused mail's draft: to open, open there, out of reach, then seen signed in. Both buttons keep their places.
    private struct DraftSignInPreview: View {
        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xxl) {
                    look("broken", hasOpened: false)
                    look("waiting")
                    look("waiting", isOutOfReach: true)
                    look("done")
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.raised)
        }

        private func look(_ status: String, hasOpened: Bool = true, isOutOfReach: Bool = false) -> some View {
            var signIn = DraftSignIn(address: "ana@example.test")
            if hasOpened { signIn.opened(after: view("broken")) }
            return ComputerStepLook(stage: signIn.stage(view(status), isOutOfReach: isOutOfReach)) { /* made up */  }
        }

        private func view(_ status: String) -> SettingsView {
            let text = """
                {"sections":[],"settings":[],"macSteps":[{"id":"google","label":"Google sign-in","section":"host",
                 "status":"\(status)","canOpen":true}]}
                """
            return madeUp { try JSONDecoder.wire.decode(SettingsView.self, from: Data(text.utf8)) }
        }
    }

    /// From a draft macOS refused to send: to open, open there, locked, then out of reach. Both buttons keep their places.
    private struct DraftAutomationPreview: View {
        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xxl) {
                    look(.messages, hasOpened: false)
                    look(.mail)
                    look(.messages, isLocked: true)
                    look(.messages, isOutOfReach: true)
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.raised)
        }

        private func look(
            _ target: AnswerResult.AutomationTarget, hasOpened: Bool = true, isLocked: Bool = false,
            isOutOfReach: Bool = false
        ) -> some View {
            let text = #"{"sections":[],"settings":[],"macSteps":[],"hostUnlock":{"isLocked":\#(isLocked)}}"#
            let view = madeUp { try JSONDecoder.wire.decode(SettingsView.self, from: Data(text.utf8)) }
            return ComputerStepLook(
                stage: .allowing(target, view: view, hasOpened: hasOpened, isOutOfReach: isOutOfReach)
            ) { /* made up */  }
        }
    }

    #Preview("Alerts, dark") { AlertsPreview().preferredColorScheme(.dark) }
    #Preview("Alerts, light") { AlertsPreview().preferredColorScheme(.light) }
    #Preview("Alerts, large text") {
        AlertsPreview(alerts: [.backupStopped, .signedOut(source: "whatsapp", name: "WhatsApp")])
            .dynamicTypeSize(.accessibility2)
    }
    #Preview("Home, finish your setup") {
        HomePreview(backup: "needed", power: "needed").preferredColorScheme(.dark)
    }
    #Preview("Home, finish your setup, light") {
        HomePreview(backup: "needed").preferredColorScheme(.light)
    }
    #Preview("Home, three at once") {
        HomePreview(backup: "broken", power: "needed", isSignedOut: true).preferredColorScheme(.dark)
    }
    #Preview("Home, all good") { HomePreview().preferredColorScheme(.dark) }
    #Preview("Home, Duo sideways", traits: .fixedLayout(width: 852, height: 786)) {
        HomePreview(backup: "broken", power: "needed")
    }
    #Preview("Waiting for you") {
        HomePreview(backup: "broken", power: "needed", isSignedOut: true, isWaitingOpen: true)
    }
    #Preview("Computer step") { StepsPreview() }
    #Preview("A draft's sign-in") { DraftSignInPreview() }
    #Preview("A draft's Automation") { DraftAutomationPreview() }
    #Preview("Computer step, dark") { StepsPreview().preferredColorScheme(.dark) }
#endif
