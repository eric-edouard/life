#if DEBUG
    import LifeNavigation
    import LifeReadState
    import LifeUI
    import LifeWire
    import SwiftUI
    import Wire

    /// Every alert's card, in the order they come.
    private struct AlertsPreview: View {
        var alerts: [SettingsAlert] = [
            .offline, .outOfReach, .memoryAIStopped(why: nil), .accessGone, .backupStopped,
            .signedOut(source: "whatsapp", name: "WhatsApp"), .pendantFull, .noBackup, .canSleep,
        ]

        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.l) {
                    ForEach(alerts, id: \.self) { SettingsAlertCard(alert: $0) }
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
            .areaPreview()
        }
    }

    /// The first screen over a made-up read, signed in nowhere.
    private struct HomePreview: View {
        @State private var life: LifeStore
        private let capture = CaptureStore.preview(.healthyRecording)

        init(backup: String = "done", power: String = "on", isSignedOut: Bool = false) {
            let life = LifeStore(path: NetworkPath())
            let settings = """
                {"sections":[],"settings":[
                 {"key":"host.neverSleep","label":"Never sleep","section":"host","value":true,"isChanged":false},
                 {"key":"backup","label":"Backup","section":"host","value":\(backup == "broken"),"isChanged":false},
                 {"key":"sources","label":"Sources","section":"sources","value":["whatsapp"],"isChanged":false}],
                 "macSteps":[{"id":"backup","label":"Backup","section":"host","status":"\(backup)","canOpen":true}],
                 "hostPower":{"state":"\(power)","isHeld":false}}
                """
            let integrations = """
                [{"id":"network:whatsapp","name":"WhatsApp","icon":"whatsapp","privacy":"","group":"messaging",
                  "requirements":[],"state":"\(isSignedOut ? "waiting_on_user" : "working")",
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
            SettingsHome().inPreviewStack().stores(in: life).environment(life).environment(OutsideThreadDoor())
                .environment(capture)
        }
    }

    #Preview("Alerts, dark") { AlertsPreview().preferredColorScheme(.dark) }
    #Preview("Alerts, light") { AlertsPreview().preferredColorScheme(.light) }
    #Preview("Alerts, large text") {
        AlertsPreview(alerts: [.canSleep, .signedOut(source: "whatsapp", name: "WhatsApp")])
            .dynamicTypeSize(.accessibility2)
    }
    #Preview("Home, computer can sleep") { HomePreview(power: "needsGrant").preferredColorScheme(.dark) }
    #Preview("Home, no backup, light") { HomePreview(backup: "needed").preferredColorScheme(.light) }
    #Preview("Home, three at once") {
        HomePreview(backup: "broken", power: "needsGrant", isSignedOut: true).preferredColorScheme(.dark)
    }
    #Preview("Home, all good") { HomePreview().preferredColorScheme(.dark) }
    #Preview("Home, sideways", traits: .landscapeLeft) { HomePreview(power: "needsGrant") }
#endif
