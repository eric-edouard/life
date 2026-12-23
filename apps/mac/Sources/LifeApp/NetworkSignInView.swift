import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI
import WebKit

struct NetworkSignInView: View {
    let title: String
    let flow: NetworkSignIn
    let supervisor: Supervisor
    @State private var started = Date()
    let onWebMode: (Bool) -> Void
    let onClose: () -> Void
    @State private var values: [String: String] = [:]
    private var words: MessagingWords.SignIn { flow.words }
    private func said(_ words: String) -> String { MessagingWords.on(words, app: title) }

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.content) {
            HStack(spacing: Brand.Spacing.row) {
                Integration.icon(flow.network, size: Brand.Size.smallIcon)
                Text(said(words.title)).font(Brand.sans(Brand.FontSize.title, Brand.Weight.bold))
                Spacer()
            }
            .padding(.top, Brand.Spacing.panelTop)
            content
            Spacer(minLength: Brand.Size.none)
            footer
        }
        .padding(.horizontal, Brand.Spacing.signInGutter)
        .padding(.bottom, Brand.Spacing.xl)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Brand.bg)
        .foregroundStyle(Brand.fg)
        .environment(\.colorScheme, .dark)
        .onChange(of: isWebStep, initial: true) { _, web in onWebMode(web) }
        .onChange(of: flow.phase) { _, now in
            if case .step(let s) = now, s.type != .cookies { values = [:] }
            if now == .starting { started = Date() }
            if now == .done {
                closeAfterConnecting()
            }
        }
    }

    private func closeAfterConnecting() {
        Task {
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            onClose()
        }
    }

    private var isWebStep: Bool {
        if case .step(let s) = flow.phase, s.cookies != nil { return true }
        return false
    }

    @ViewBuilder private var content: some View {
        switch flow.phase {
        case .starting:
            HStack(spacing: Brand.Spacing.row) {
                Spinner()
                Text(said(words.settingUp)).font(Brand.sans(Brand.FontSize.largeBody)).foregroundStyle(Brand.muted)
            }
            .padding(.top, Brand.Spacing.m)
            let installed = supervisor.integrations.contains {
                $0.network == flow.network && $0.isHomeserverMissing != true
            }
            if let live = flow.stageProgress {
                Sentence(live.label)
                ProgressView(value: live.completed, total: live.total)
                    .tint(Brand.fg)
                    .accessibilityLabel("Messaging setup steps completed")
            } else if let note = flow.startingNote {
                Sentence(installed ? words.installed : note)
                ProgressView(value: installed ? 1 : 0, total: 2)
                    .tint(Brand.fg)
                    .accessibilityLabel("Messaging setup steps completed")
            }
            TimelineView(.periodic(from: started, by: 1)) { context in
                let seconds = max(0, Int(context.date.timeIntervalSince(started)))
                Sentence(
                    words.elapsed.replacingOccurrences(of: "{time}", with: "\(seconds / 60)m \(seconds % 60)s"))
            }
        case .step(let step) where step.cookies != nil:
            if let cookies = step.cookies {
                Text(
                    "Sign in below. Password autofill and passkeys don't work in this window: use your password, or a code sent to your phone. Life reads the session in memory only and closes this window automatically once \(title) connects."
                )
                .font(Brand.sans(Brand.TextSize.line))
                .foregroundStyle(Brand.muted)
                MacSignInWebView(step: cookies) { answers in
                    flow.submit(answers)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: Brand.control))
            }
        case .step(let step), .sending(let step):
            ScrollView {
                VStack(alignment: .leading, spacing: Brand.Spacing.m) {
                    if let instructions = step.instructions, !instructions.isEmpty {
                        Text(instructions).font(Brand.sans(Brand.FontSize.body)).foregroundStyle(Brand.muted)
                            .lineSpacing(
                                Brand.Spacing.tight)
                    }
                    if let opens = step.opens {
                        Chip(
                            words: words.open.replacingOccurrences(
                                of: "{site}", with: opens.host ?? opens.absoluteString)
                        ) { Browser.open(opens) }
                    }
                    ForEach(step.fields) { field in
                        Field(
                            label: field.name,
                            text: Binding(get: { values[field.id] ?? "" }, set: { values[field.id] = $0 }),
                            secure: field.type == "password" || field.type == "token"
                        )
                        .disabled(flow.phase != .step(step))
                        if let desc = field.description, !desc.isEmpty {
                            Text(desc).font(Brand.sans(Brand.FontSize.small)).foregroundStyle(Brand.muted)
                        }
                    }
                }
            }
            .scrollIndicators(.hidden)
        case .waiting(let step):
            VStack(alignment: .leading, spacing: Brand.Spacing.content) {
                if let instructions = flow.waitingInstructions(for: step), !instructions.isEmpty {
                    Text(instructions).font(Brand.sans(Brand.FontSize.body)).foregroundStyle(Brand.muted).lineSpacing(
                        Brand.Spacing.tight)
                }
                if let display = step.display, let data = display.data {
                    if display.type == .qrCode, let image = QR.image(data) {
                        HStack {
                            Spacer()
                            QRCode(image: image)
                            Spacer()
                        }
                    } else {
                        KeyBlock(key: data)
                        if display.type == .code {
                            HStack {
                                Spacer()
                                Chip(words: words.copyCode) {
                                    NSPasteboard.general.clearContents()
                                    NSPasteboard.general.setString(data, forType: .string)
                                }
                                Spacer()
                            }
                        }
                    }
                }
                HStack(spacing: Brand.Spacing.s) {
                    Spinner()
                    Text(said(words.waiting)).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(
                        Brand.muted)
                }
                if let fallback = step.fallbackFlow {
                    Chip(words: fallback == "phone" ? words.byPhone : words.anotherWay, small: true) {
                        flow.start(flow: fallback)
                    }
                }
            }
        case .done:
            HStack(spacing: Brand.Spacing.s) {
                Text("✓").font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold)).foregroundStyle(Brand.ok)
                Text(said(words.connected)).font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
            }
            .padding(.top, Brand.Spacing.m)
        case .cancelled:
            Sentence(words.cancelled)
        case .failed(let why):
            Text(why).font(Brand.sans(Brand.FontSize.body)).foregroundStyle(Brand.flag).lineSpacing(
                Brand.Spacing.tight)
        }
    }

    @ViewBuilder private var footer: some View {
        HStack(spacing: Brand.Spacing.row) {
            Spacer()
            switch flow.phase {
            case .step(let step) where step.cookies == nil:
                let isFilled = step.fields.allSatisfy { !(values[$0.id] ?? "").trimmed.isEmpty }
                Button(words.next) {
                    let answers = values
                    values = [:]
                    flow.submit(answers)
                }
                .buttonStyle(CreamButton())
                .disabled(!isFilled)
                .opacity(isFilled ? Brand.Opacity.opaque : Brand.Opacity.disabled)
            case .starting:
                Chip(words: words.cancel) { flow.cancel() }
                Chip(words: words.finishLater) { onClose() }
            case .sending:
                HStack(spacing: Brand.Spacing.s) {
                    Spinner()
                    Text(words.sending).font(Brand.sans(Brand.FontSize.body)).foregroundStyle(Brand.muted)
                }
            case .cancelled:
                Chip(words: words.close) { onClose() }
                Button(words.tryAgain) { flow.start() }.buttonStyle(CreamButton())
            case .failed:
                Button(words.tryAgain) { flow.start() }.buttonStyle(CreamButton())
            default:
                EmptyView()
            }
        }
    }
}

/// Manages one macOS window for messaging bridge sign-in, shared by `SetupWindow` and `MenuBar`.
