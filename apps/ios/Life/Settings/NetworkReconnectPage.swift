import LifeMessaging
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Reconnects a signed-out messaging bridge from Settings’ Messaging networks (`reconnect_messaging_network`).
internal struct NetworkReconnectPage: View {
    internal let source: String
    internal let label: String

    @Environment(LifeStore.self) private var life: LifeStore
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(\.dismiss) private var dismiss: DismissAction
    @Environment(\.openURL) private var openURL: OpenURLAction
    @State private var store: NetworkReconnectStore?
    @State private var values: [String: String] = [:]

    private var activeCookieStep: BridgeSignInStep? {
        switch store?.phase {
        case .step(let step), .sending(let step):
            step.type == .cookies && step.cookies != nil ? step : nil
        default:
            nil
        }
    }

    internal var body: some View {
        Group {
            if let step = activeCookieStep, let cookies = step.cookies {
                cookiesStage(step, cookies: cookies, isSending: isSendingPhase)
            } else {
                SettingsScroll(spacing: Metrics.Spacing.xl) {
                    MessagingOutOfReach()
                    header
                    RemindAgain(ids: ["network:\(source)"], about: "When \(label) is signed out")
                    stage
                        .motion(Motion.standard, value: store?.phase)
                }
            }
        }
        .navigationTitle("Sign in to \(label)")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            let reconnect: NetworkReconnectStore = .init(
                network: source,
                onDone: { [life] in await life.refreshAfterNetworkReconnect() },
                call: { [life] request in try await life.reconnectMessagingNetwork(request) }
            )
            store = reconnect
            if !life.isOutOfReach {
                reconnect.start()
            }
        }
        .onChange(of: life.isOutOfReach) { _, unavailable in
            if !unavailable, store?.phase == .idle { store?.start() }
        }
        .onChange(of: store?.phase) { _, phase in
            if case .step = phase { values = [:] }
        }
        .onDisappear {
            store?.stop()
        }
    }

    private var isSendingPhase: Bool {
        if case .sending = store?.phase { true } else { false }
    }

    private var header: some View {
        HStack(spacing: Metrics.Spacing.s) {
            ProductTile(product: KnownProduct(id: source), name: label)
            Text(label).font(.rowTitle).foregroundStyle(Palette.fg)
        }
    }

    @ViewBuilder private var stage: some View {
        switch store?.phase ?? .idle {
        case .idle:
            if !life.isOutOfReach { startingRow }
        case .starting:
            startingRow
        case .step(let step):
            inputStage(step, isSending: false)
        case .sending(let step):
            inputStage(step, isSending: true)
        case .waiting(let step):
            waitingStage(step)
        case .done:
            doneStage
        case .failed(let why):
            failedStage(why)
        }
    }

    private var startingRow: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Spinner()
            // The first app added downloads its server.
            Text(
                integrations.value?.integration("network:\(source)")?.canAddFromPhone == true
                    ? "Getting \(label) ready on your computer. The first app takes a few minutes."
                    : "Starting \(label) sign-in…"
            )
            .font(.body15).foregroundStyle(Palette.muted)
        }
    }

    private var doneStage: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(.tick, size: Metrics.Chat.badge).foregroundStyle(Palette.ok)
                Text("\(label) connected").font(.rowTitle).foregroundStyle(Palette.fg)
            }
            Button(GlanceCopy.done) { dismiss() }
                .buttonStyle(.pill(.done))
        }
    }

    private func cookiesStage(
        _ step: BridgeSignInStep, cookies: BridgeSignInStep.Cookies, isSending: Bool
    ) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            MessagingOutOfReach()
            Text(
                "Sign in below. Password autofill and passkeys don’t work here: use your password, or a code sent to your phone. Life reads the session in memory only and connects \(label) automatically."
            )
            .font(.line)
            .foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Metrics.Spacing.l)
            if isSending {
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                    Text("Connecting \(label)…").font(.line).foregroundStyle(Palette.muted)
                }
                .padding(.horizontal, Metrics.Spacing.l)
            } else {
                PhoneSignInWebView(step: cookies) { answers in
                    store?.submit(answers)
                }
                .id(step.stepId)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .disabled(life.isOutOfReach)
            }
        }
        .padding(.top, Metrics.Spacing.s)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Palette.bg)
    }

    private func inputStage(_ step: BridgeSignInStep, isSending: Bool) -> some View {
        let isFilled: Bool = step.fields.allSatisfy { field in
            !(values[field.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let instructions = step.instructions, !instructions.isEmpty {
                Text(instructions).font(.body15).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(step.fields) { field in
                fieldRow(field, isSending: isSending)
            }
            Button(PhoneCopy.continueAction) {
                let submitted: [String: String] = values
                values = [:]
                store?.submit(submitted)
            }
            .buttonStyle(.pill(.filled, isBusy: isSending))
            .disabled(!isFilled || isSending || life.isOutOfReach)
            fallbackButton(step.fallbackFlow, isDisabled: isSending || life.isOutOfReach)
        }
    }

    /// What iOS can fill in by itself: the person's own number, their address, or the code just texted to them.
    private static func content(of field: BridgeSignInStep.Field) -> UITextContentType? {
        switch (field.type ?? field.id).lowercased() {
        case "email": .emailAddress
        case "phone_number": .telephoneNumber
        case "2fa_code": .oneTimeCode
        default: field.id.lowercased() == "email" ? .emailAddress : nil
        }
    }

    private func fieldRow(_ field: BridgeSignInStep.Field, isSending: Bool) -> some View {
        let binding: Binding<String> = Binding(get: { values[field.id] ?? "" }, set: { values[field.id] = $0 })
        return VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Caps(field.name)
            if field.isSecret {
                SignInField(prompt: field.name, text: binding, content: .password, isSecret: true)
                    .disabled(isSending || life.isOutOfReach)
            } else if let content = Self.content(of: field) {
                SignInField(prompt: field.name, text: binding, content: content)
                    .disabled(isSending || life.isOutOfReach)
            } else {
                Field(prompt: field.name, text: binding, surface: .sheet)
                    .disabled(isSending || life.isOutOfReach)
            }
            if let desc = field.description, !desc.isEmpty {
                Text(desc).font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func waitingStage(_ step: BridgeSignInStep) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let instructions = NetworkReconnectWords.instructions(for: step, of: source), !instructions.isEmpty {
                Text(instructions).font(.body15).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let display = step.display, let data = display.data, !data.isEmpty {
                waitingDisplay(display, data: data)
            }
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small)
                Text("Waiting for \(label)…").font(.line).foregroundStyle(Palette.muted)
            }
            fallbackButton(step.fallbackFlow, isDisabled: life.isOutOfReach)
        }
    }

    @ViewBuilder private func waitingDisplay(_ display: BridgeSignInStep.Display, data: String) -> some View {
        if display.type == .qrCode {
            HStack {
                Spacer(minLength: 0)
                QRImage(text: data)
                    .frame(width: Metrics.payCode, height: Metrics.payCode)
                    .accessibilityLabel("\(label) sign-in QR code")
                Spacer(minLength: 0)
            }
        } else {
            HStack(spacing: Metrics.Spacing.s) {
                Text(data)
                    .font(.header)
                    .foregroundStyle(Palette.fg)
                    .textSelection(.enabled)
                Spacer(minLength: 0)
                CopyButton(text: data, label: "Copy sign-in code")
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.m)
            .frame(maxWidth: .infinity)
            .cardGlass()
            if let url = NetworkReconnectWords.appURL(of: source) {
                Button("Open \(label)") { openURL(url) }
                    .buttonStyle(.pill(.quiet, size: .row))
            }
        }
    }

    @ViewBuilder private func fallbackButton(_ flow: String?, isDisabled: Bool) -> some View {
        if let flow, let reconnect = store {
            Button(NetworkReconnectWords.alternateFlowLabel(for: flow)) {
                values = [:]
                reconnect.start(flow: flow)
            }
            .buttonStyle(.pill(.quiet, size: .compact))
            .disabled(isDisabled)
        }
    }

    private func failedStage(_ why: String) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text(why).font(.body15).foregroundStyle(Palette.flag)
                .fixedSize(horizontal: false, vertical: true)
            Button(PhoneCopy.tryAgain) { store?.start() }
                .buttonStyle(.pill(.filled))
                .disabled(life.isOutOfReach)
        }
    }
}
