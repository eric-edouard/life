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

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.content) {
            HStack(spacing: Brand.Spacing.row) {
                Integration.icon(flow.network, size: Brand.Size.smallIcon)
                Text("Connect \(title)").font(Brand.sans(Brand.FontSize.title, Brand.Weight.bold))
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
                Text("Setting up \(title)…").font(Brand.sans(Brand.FontSize.largeBody)).foregroundStyle(Brand.muted)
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
                Sentence(installed ? "Server installed. Waiting for the sign-in instructions…" : note)
                ProgressView(value: installed ? 1 : 0, total: 2)
                    .tint(Brand.fg)
                    .accessibilityLabel("Messaging setup steps completed")
            }
            TimelineView(.periodic(from: started, by: 1)) { context in
                let seconds = max(0, Int(context.date.timeIntervalSince(started)))
                Sentence("Elapsed \(seconds / 60)m \(seconds % 60)s. Cancelling stops setup cleanly.")
            }
            if flow.network == "whatsapp" {
                Sentence("The QR link is for sending. It isn’t needed to read WhatsApp on this Mac.")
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
                    if let words = step.instructions, !words.isEmpty {
                        Text(words).font(Brand.sans(Brand.FontSize.body)).foregroundStyle(Brand.muted)
                            .lineSpacing(
                                Brand.Spacing.tight)
                    }
                    if let opens = step.opens {
                        Chip(words: "Open \(opens.host ?? opens.absoluteString)") { Browser.open(opens) }
                    }
                    ForEach(step.fields ?? []) { field in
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
                if let words = flow.waitingInstructions(for: step), !words.isEmpty {
                    Text(words).font(Brand.sans(Brand.FontSize.body)).foregroundStyle(Brand.muted).lineSpacing(
                        Brand.Spacing.tight)
                }
                if let display = step.display, let data = display.data {
                    if display.type == .qr, let image = QR.image(data) {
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
                                Chip(words: "Copy code") {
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
                    Text("Waiting for you in \(title)…").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(
                        Brand.muted)
                }
                if let fallback = step.fallbackFlow {
                    Chip(words: fallback == "phone" ? "Use phone number instead" : "Try another way", small: true) {
                        flow.start(flow: fallback)
                    }
                }
            }
        case .done:
            HStack(spacing: Brand.Spacing.s) {
                Text("✓").font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold)).foregroundStyle(Brand.ok)
                Text("\(title) connected.").font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
            }
            .padding(.top, Brand.Spacing.m)
        case .cancelled:
            Sentence("Setup cancelled. You can try again whenever you’re ready.")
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
                let isFilled = (step.fields ?? []).allSatisfy { !(values[$0.id] ?? "").trimmed.isEmpty }
                Button("Continue") {
                    let answers = values
                    values = [:]
                    flow.submit(answers)
                }
                .buttonStyle(CreamButton())
                .disabled(!isFilled)
                .opacity(isFilled ? Brand.Opacity.opaque : Brand.Opacity.disabled)
            case .starting:
                Chip(words: "Cancel") { flow.cancel() }
                Chip(words: "Finish later") { onClose() }
            case .sending:
                HStack(spacing: Brand.Spacing.s) {
                    Spinner()
                    Text("Signing in…").font(Brand.sans(Brand.FontSize.body)).foregroundStyle(Brand.muted)
                }
            case .cancelled:
                Chip(words: "Close") { onClose() }
                Button("Try again") { flow.start() }.buttonStyle(CreamButton())
            case .failed:
                Button("Try again") { flow.start() }.buttonStyle(CreamButton())
            default:
                EmptyView()
            }
        }
    }
}

/// Manages one macOS window for messaging bridge sign-in, shared by `SetupWindow` and `MenuBar`.
