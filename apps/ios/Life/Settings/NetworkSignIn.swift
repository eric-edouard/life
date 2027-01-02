import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Signing in to one messaging app from this phone (`reconnect_messaging_network`): over Messaging networks as a sheet,
/// or as the page an alert's fix lands on. It begins on his tap.
struct NetworkSignIn: View {
    let source: String
    let label: String
    /// A sheet's own Close; nil on a page.
    var close: (() -> Void)?
    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(OutsideThreadDoor.self) private var door
    @State private var store: NetworkReconnectStore?
    @State private var values: [String: String] = [:]
    /// His look for Messages on the computer.
    @State private var look: NetworkSignInStage.MessagesLook = .notYet
    @State private var isCopied = false

    private var phase: BridgeSignInPhase? { store?.phase }

    /// A network's own web page takes the whole height: it scrolls by itself.
    private var webStep: (step: BridgeSignInStep, cookies: BridgeSignInStep.Cookies)? {
        guard case .step(let step) = phase, step.type == .cookies, let cookies = step.cookies else { return nil }
        return (step, cookies)
    }

    /// Keyboard-driven stages expand immediately to `.large` so the keypad never covers inputs or action buttons.
    private var expandsSheet: Bool {
        if case .form = stage.content { return true }
        if case .sending = phase { return true }
        return false
    }

    var body: some View {
        // Never a Group: its `onDisappear` would follow each branch, and cancel the sign-in on the way to "Connecting".
        ZStack {
            if let webStep {
                NetworkSignInWeb(label: label, step: webStep.step, cookies: webStep.cookies, close: close) {
                    store?.submit($0)
                }
            } else if let close {
                stageContent(showsActions: false)
                    .sheetScroll {
                        SheetHeader(close: close)
                    } buttons: {
                        sheetButtons
                    }
                    .fittedSheet(expands: expandsSheet)
            } else {
                SettingsPageScaffold(title: "") {
                    stageContent(showsActions: true)
                    RemindAgain(ids: ["network:\(source)"], about: "When \(label) is signed out")
                }
            }
        }
        .task { if store == nil { prepare() } }
        .task(id: isCopied) { await clearCopied() }
        .onChange(of: phase) { _, phase in
            if case .step = phase { values = [:] }
            if phase == .done { Haptics.play(.success) }
        }
        .onDisappear { store?.stop() }
    }

    private func clearCopied() async {
        guard isCopied else { return }
        do { try await Task.sleep(for: .seconds(2)) } catch { return }
        isCopied = false
    }

    private var stage: NetworkSignInStage {
        source == "imessage"
            ? NetworkSignInStage(messages: .init(integration), look: look, label: label)
            : NetworkSignInStage(
                source, label: label, phase: phase, hasBegun: store?.hasBegun ?? false,
                isFirstNetwork: integration?.canAddFromPhone == true || integration?.isHomeserverMissing == true)
    }

    private var isFilled: Bool {
        guard case .form(let step) = stage.content else { return true }
        return step.fields.allSatisfy {
            !(values[$0.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    private func stageContent(showsActions: Bool) -> some View {
        VStack(spacing: Metrics.Spacing.l) {
            MessagingOutOfReach()
            NetworkSignInLook(
                source: source, label: label, appearance: integration?.appearance, stage: stage, values: $values,
                isCopied: isCopied, isOutOfReach: life.isOutOfReach, showsActions: showsActions, act: act,
                tryAgain: start
            ) { flow in
                values = [:]
                store?.start(flow: flow)
            }
        }
    }

    /// Pinned above the keyboard in `sheetScroll`'s bottom bar so inputs and the primary action are never covered.
    @ViewBuilder private var sheetButtons: some View {
        let canAct = isFilled && (!stage.asksComputer || !life.isOutOfReach)
        let title = isCopied ? "Code copied" : stage.button
        VStack(spacing: Metrics.Spacing.s) {
            if let title {
                Button(title, action: act)
                    .buttonStyle(.pill(.filled, isBusy: stage.isBusy))
                    .disabled(stage.isBusy || !canAct)
                    .accessibilityIdentifier(AID.finishAct)
            }
            if let flow = stage.otherFlow {
                Button(NetworkReconnectWords.alternateFlowLabel(for: flow)) {
                    values = [:]
                    store?.start(flow: flow)
                }
                .buttonStyle(.pill(.quiet))
                .disabled(life.isOutOfReach)
            }
            if stage.act == .openUpdates {
                Button(PhoneCopy.tryAgain, action: start).buttonStyle(.pill(.quiet)).disabled(life.isOutOfReach)
            }
        }
    }

    private var integration: Integration? { integrations.value?.integration(ofNetwork: source) }

    private func prepare() {
        store = NetworkReconnectStore(
            network: source, onDone: { [life] in await life.refreshAfterNetworkReconnect() },
            call: { [life] in try await life.reconnectMessagingNetwork($0) })
    }

    private func act() {
        switch stage.act {
        case .close: if let close { close() } else { dismiss() }
        case .start: start()
        case .openUpdates: door.openUpdates()
        case .openApp:
            guard case .qrCode(let data) = stage.content, let url = URL(string: data) else { return }
            openURL(url)
        case .submit:
            let answers = values
            values = [:]
            store?.submit(answers)
        case .copyCode:
            guard case .code(let code) = stage.content else { return }
            UIPasteboard.general.string = code
            isCopied = true
            Haptics.play(.success)
            if let url = NetworkReconnectWords.appURL(of: source) { openURL(url) }
        case .lookAgain: Task { await lookForMessages() }
        }
    }

    private func start() {
        // When Telegram is installed on this phone, its `qr` flow delivers a `tg://login?token=` link that
        // approves in one tap inside Telegram instead of typing a phone number and code.
        if source == "telegram", let tg = URL(string: "tg://"), UIApplication.shared.canOpenURL(tg) {
            store?.start(flow: "qr")
        } else {
            store?.start()
        }
    }

    private func lookForMessages() async {
        look = .looking
        await life.refreshNetworks()
        look = .looked(
            life.isOutOfReach
                ? (hostUpdates.isUpdatingComputer
                    ? "Your computer is updating right now. Try again once it’s back."
                    : life.isUnknownPhone
                        ? "Your computer doesn’t know this \(DestinationCopy.phone) right now."
                        : "Your computer isn’t answering right now. Try again.")
                : nil)
    }
}

/// How the stage looks, whatever the network.
private struct NetworkSignInLook: View {
    let source: String
    let label: String
    var appearance: IntegrationAppearance?
    let stage: NetworkSignInStage
    @Binding var values: [String: String]
    var isCopied = false
    var isOutOfReach = false
    var showsActions = true
    let act: () -> Void
    var tryAgain: () -> Void = { /* only beside Updates */  }
    var changeFlow: (String) -> Void = { _ in /* only a network with two ways in */ }

    private var isFilled: Bool {
        guard case .form(let step) = stage.content else { return true }
        return step.fields.allSatisfy {
            !(values[$0.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            SetupStage(
                title: stage.title, lead: stage.lead, lines: stage.lines,
                button: showsActions ? (isCopied ? "Code copied" : stage.button) : nil, isBusy: stage.isBusy,
                canAct: isFilled && (!stage.asksComputer || !isOutOfReach), id: AID.finishAct, act: act
            ) {
                NetworkSignInPicture(
                    source: source, label: label, link: stage.link, appearance: appearance)
            } extra: {
                content
            }
            if showsActions, let flow = stage.otherFlow {
                Button(NetworkReconnectWords.alternateFlowLabel(for: flow)) { changeFlow(flow) }
                    .buttonStyle(.pill(.quiet))
                    .disabled(isOutOfReach)
            }
            if showsActions, stage.act == .openUpdates {
                Button(PhoneCopy.tryAgain, action: tryAgain).buttonStyle(.pill(.quiet)).disabled(isOutOfReach)
            }
        }
        .motion(Motion.standard, value: stage)
    }

    @ViewBuilder private var content: some View {
        switch stage.content {
        case .code(let code):
            // Read out in two halves, a space where the network writes a dash.
            Text(code.replacing("-", with: " ")).font(.settingsState).foregroundStyle(Palette.fg)
                .multilineTextAlignment(.center).textSelection(.enabled)
                .accessibilityLabel(code.filter { $0 != "-" }.map(String.init).joined(separator: " "))
        case .qrCode(let data):
            QRImage(text: data).frame(width: Metrics.payCode, height: Metrics.payCode)
                .accessibilityLabel("\(label) sign-in QR code")
        case .form(let step):
            VStack(spacing: Metrics.Spacing.m) { ForEach(step.fields, content: field) }.disabled(isOutOfReach)
        case nil: EmptyView()
        }
    }

    /// What iOS can fill in by itself: the person's own number, their address, or the code just texted to them.
    private static func content(of field: BridgeSignInStep.Field) -> UITextContentType? {
        switch field.type?.lowercased() {
        case "email": .emailAddress
        case "phone_number": .telephoneNumber
        case "2fa_code": .oneTimeCode
        // A bridge that names no type still says which field takes the number: it gets the number pad, no microphone.
        default:
            if field.id.lowercased() == "email" {
                .emailAddress
            } else if field.id.lowercased().hasPrefix("phone") {
                .telephoneNumber
            } else {
                nil
            }
        }
    }

    private func field(_ field: BridgeSignInStep.Field) -> some View {
        let text = Binding(get: { values[field.id] ?? "" }, set: { values[field.id] = $0 })
        return VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if field.isSecret {
                // Omit `.password` content type on third-party bridge forms so iOS does not offer to save LINE's
                // password under Life's domain on top of the PIN verification step.
                SignInField(prompt: field.name, text: text, content: nil, isSecret: true)
            } else if let content = Self.content(of: field) {
                SignInField(prompt: field.name, text: text, content: content)
            } else {
                Field(prompt: field.name, text: text, surface: .sheet)
            }
            if let words = field.description, !words.isEmpty {
                Text(words).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The network's own page, where he signs in.
private struct NetworkSignInWeb: View {
    let label: String
    let step: BridgeSignInStep
    let cookies: BridgeSignInStep.Cookies
    let close: (() -> Void)?
    let submit: ([String: String]) -> Void
    @Environment(LifeReachability.self) private var reachability
    @State private var isKeyboardShown = false

    var body: some View {
        Group {
            if let close {
                page.sheetBars { SheetHeader(title: "Sign in to \(label)", close: close) }
                    .presentationDetents([.large])
                    .presentationBackground(Palette.sheet)
            } else {
                page.navigationTitle("Sign in to \(label)").navigationBarTitleDisplayMode(.inline)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            isKeyboardShown = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            isKeyboardShown = false
        }
    }

    private var page: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            MessagingOutOfReach()
            if !isKeyboardShown {
                Text(
                    NetworkSignInStage.webPassword(label)
                        + " Type it, or use a code sent to your phone: autofill and passkeys don’t work here."
                )
                .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, Metrics.gutter)
            }
            PhoneSignInWebView(step: cookies, caught: submit)
                .id(step.stepId)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .disabled(reachability.isOutOfReach)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// The app and Life, and the line between them: open, running, or one.
private struct NetworkSignInPicture: View {
    let source: String
    let label: String
    let link: NetworkSignInStage.Link
    var appearance: IntegrationAppearance?

    var body: some View {
        HStack(spacing: Metrics.Spacing.l) {
            ProductTile(
                product: KnownProduct(id: source), name: label, size: Metrics.Settings.signInDisc, isRound: true,
                fill: Palette.tint, appearance: appearance)
            SignInLink(link: link)
                .frame(width: Metrics.Settings.signInLink, height: Metrics.Settings.signInLinkHeight)
            ProductTile(
                product: .life, name: "Life", size: Metrics.Settings.signInDisc, isRound: true, fill: Palette.tint)
        }
        .frame(maxWidth: .infinity)
        .accessibilityHidden(true)
    }
}

private struct SignInLink: View {
    let link: NetworkSignInStage.Link
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let dash: CGFloat = 8

    var body: some View {
        switch link {
        case .joined: Capsule().fill(Palette.ok)
        case .apart:
            HStack(spacing: Metrics.Spacing.l) {
                Capsule().fill(Palette.faint)
                Capsule().fill(Palette.faint)
            }
        case .joining:
            TimelineView(.animation(paused: reduceMotion)) { context in
                let run = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.6) / 0.6
                Canvas { drawing, size in
                    let period = Self.dash * 2
                    var x = reduceMotion ? 0 : CGFloat(run) * period - period
                    while x < size.width {
                        let mark = CGRect(x: x, y: 0, width: Self.dash, height: size.height)
                        drawing.fill(Path(mark), with: .color(Palette.fg))
                        x += period
                    }
                }
            }
            .clipShape(.capsule)
        }
    }
}

#if DEBUG
    private struct SignInSample: View {
        let source: String
        let label: String
        let phase: BridgeSignInPhase?
        var hasBegun = false
        @State private var values: [String: String] = [:]

        var body: some View {
            NetworkSignInLook(
                source: source, label: label,
                stage: NetworkSignInStage(source, label: label, phase: phase, hasBegun: hasBegun), values: $values,
                act: { /* made up */  }
            )
            .padding(Metrics.gutter)
            .background(Palette.raised)
        }

        static func step(_ json: String) -> BridgeSignInStep {
            CatalogView.fixture(#"{"loginId":"L1","stepId":"s",\#(json)}"#)
        }

        static let phone = step(
            #""type":"user_input","fallbackFlow":"qr","fields":[{"id":"phone","name":"Phone number","description":"With its country code."}]"#
        )
        static let code = step(
            #""type":"display_and_wait","fallbackFlow":"qr","display":{"type":"code","data":"K7QM-2XWD"}"#)
        static let qrCode = step(
            #""type":"display_and_wait","fallbackFlow":"phone","display":{"type":"qr","data":"made up"}"#)
        static let form = step(
            #""type":"user_input","fields":[{"id":"email","name":"Email","type":"email"},{"id":"password","name":"Password","type":"password"}]"#
        )
    }

    #Preview("Sign in: WhatsApp, every state") {
        ScrollView {
            SignInSample(source: "whatsapp", label: "WhatsApp", phase: nil)
            SignInSample(source: "whatsapp", label: "WhatsApp", phase: .starting)
            SignInSample(source: "whatsapp", label: "WhatsApp", phase: .step(SignInSample.phone))
            SignInSample(source: "whatsapp", label: "WhatsApp", phase: .waiting(SignInSample.code))
            SignInSample(source: "whatsapp", label: "WhatsApp", phase: .waiting(SignInSample.qrCode))
            SignInSample(source: "whatsapp", label: "WhatsApp", phase: .done)
        }
    }
    #Preview("Sign in: LINE, every state, dark") {
        ScrollView {
            SignInSample(source: "line", label: "LINE", phase: .step(SignInSample.form))
            SignInSample(source: "line", label: "LINE", phase: .sending(SignInSample.form))
            SignInSample(
                source: "line", label: "LINE", phase: .failed("Your computer isn’t answering right now. Try again."),
                hasBegun: true)
            SignInSample(source: "line", label: "LINE", phase: .done)
        }
        .preferredColorScheme(.dark)
    }
    #Preview("Sign in: iMessage, every state") {
        ScrollView {
            ForEach([NetworkSignInStage.Messages.notSetUp, .needsAccess, .empty, .found], id: \.self) {
                NetworkSignInLook(
                    source: "imessage", label: "iMessage", stage: NetworkSignInStage(messages: $0, label: "iMessage"),
                    values: .constant([:]), act: { /* made up */  }
                )
                .padding(Metrics.gutter)
            }
        }
        .background(Palette.raised)
    }
    #Preview("Sign in: largest text") {
        ScrollView { SignInSample(source: "whatsapp", label: "WhatsApp", phase: .waiting(SignInSample.code)) }
            .dynamicTypeSize(.accessibility5)
    }
#endif
