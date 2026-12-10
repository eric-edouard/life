import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 9, pairing: on first setup, the invite and QR to pair his phone (closing once it pairs); reopened from
/// `Pair an app…`, the QR and pairing code for a phone or any app he connects.
struct PhoneStep: View {
    let setup: Setup

    private var mode: Mode {
        if setup.paired { return .paired }
        return setup.pairedAtEntry ? .app : .firstPhone
    }

    private enum Mode {
        case firstPhone, app, paired

        var title: String {
            switch self {
            case .firstPhone: "Now your iPhone"
            case .app: "Pair an app"
            case .paired: "Your phone is in"
            }
        }

        var lead: String {
            switch self {
            case .firstPhone: "Everything else happens on your phone, with Life."
            case .app: "Scan with Life on your iPhone, or type the pairing code in any app you connect."
            case .paired: "Life goes on from there."
            }
        }
    }

    var body: some View {
        SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Question(mode.title) }
            Part(at: 1) { Lead(mode.lead) }
            Part(at: 2) {
                switch mode {
                case .app:
                    scan
                case .firstPhone, .paired:
                    HStack(alignment: .top, spacing: 16) {
                        invite
                        scan
                    }
                }
            }
        }
        .onAppear { setup.enterPhone() }
        .onDisappear { setup.hideCode() }
    }

    /// The mail he was sent, and where it is: one column, as it arrives.
    private var invite: some View {
        let target = setup.email.trimmed
        let line =
            target.isEmpty
            ? "Open the TestFlight invite in your email"
            : "Open the TestFlight invite sent to \(target)"
        return VStack(alignment: .leading, spacing: 10) {
            NumberedStep(n: 1, words: line)
            MailMock()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The QR the phone scans (auto-shown for 5 minutes) and the pairing code any app asks for; on first setup, also
    /// waits for the phone to pair.
    private var scan: some View {
        VStack(alignment: .leading, spacing: 10) {
            if mode != .app {
                NumberedStep(n: 2, words: "Then open Life and scan this")
            }
            if mode == .paired {
                Text("✓ Paired").font(Brand.sans(Brand.TextSize.body)).foregroundStyle(Brand.ok)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 60)
            } else {
                if let qr = setup.qr {
                    QRCode(image: qr).frame(maxWidth: .infinity)
                } else if setup.loadingCode {
                    HStack(spacing: 10) {
                        Spinner()
                        Text("Preparing pairing code…").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(
                            Brand.muted)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
                } else {
                    VStack(spacing: 10) {
                        if let why = setup.pairingWhy {
                            Text(why).font(Brand.sans(Brand.TextSize.heading)).foregroundStyle(Brand.flag)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                        } else if setup.codeExpired {
                            Text("Code expired after 5 minutes.").font(Brand.sans(Brand.TextSize.heading))
                                .foregroundStyle(Brand.muted)
                        }
                        Chip(words: setup.codeExpired ? "Show a new code" : "Show the code") { setup.showCode() }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 32)
                }
                if mode == .firstPhone, setup.qr != nil {
                    HStack(spacing: 10) {
                        Spinner()
                        Text("Waiting for your phone…").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(
                            Brand.muted)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !setup.pairingCode.isEmpty {
                    (Text("Pairing code: ").font(Brand.sans(Brand.TextSize.line)).foregroundColor(Brand.muted)
                        + Text(setup.pairingCode).font(Brand.mono(15)).foregroundColor(Brand.fg))
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: mode == .app ? .center : .leading)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
