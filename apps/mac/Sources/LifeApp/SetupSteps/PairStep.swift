import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 9, pairing: on first setup, where to get the phone app and the QR to pair his phone (closing once it pairs);
/// reopened from `Pair an app…`, the QR and pairing code for a phone or any app he connects.
struct PairStep: View {
    let setup: Setup

    private var mode: Setup.PairMode { setup.pairMode }

    var body: some View {
        SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Question(mode.title) }
            Part(at: 1) { Lead(mode.lead) }
            Part(at: 2) {
                switch mode {
                case .app:
                    VStack(alignment: .leading, spacing: Brand.Spacing.l) {
                        scan
                        connector
                    }
                case .firstPhone, .paired:
                    VStack(alignment: .leading, spacing: Brand.Spacing.l) {
                        install
                        scan
                    }
                }
            }
        }
        .onAppear { setup.enterPair() }
        .onChange(of: setup.supervisor.info?.phonePaired) { _, _ in setup.watchPhone() }
        .onDisappear { setup.hideCode() }
    }

    /// Where an assistant adds Life (`life app`'s `connectorAddress`, the address the phone's Devices and pairing shows), with
    /// its copy: the first thing Claude, ChatGPT or any MCP app asks, before the pairing code. None without a web address.
    @ViewBuilder private var connector: some View {
        if let url = setup.supervisor.info?.connectorAddress {
            VStack(alignment: .leading, spacing: Brand.Spacing.row) {
                Text("Connector address").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                HStack(spacing: Brand.Spacing.row) {
                    Text(url).font(Brand.mono(Brand.TextSize.body)).foregroundStyle(Brand.fg)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: Brand.Spacing.row)
                    CopyChip(text: url)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// Where the phone app comes from: Life sends no invite, the person who gave him Life does (a TestFlight link or
    /// an invite by email).
    private var install: some View {
        NumberedStep(
            n: 1,
            words:
                "Install Life on your iPhone from TestFlight, with the link or invite from the person who gave you Life"
        )
    }

    /// The QR the phone scans (auto-shown for 5 minutes) and the pairing code any app asks for; on first setup, also
    /// waits for the phone to pair.
    private var scan: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.row) {
            if mode != .app {
                NumberedStep(n: 2, words: "Then open Life and scan this")
            }
            if mode == .paired {
                Text("✓ Paired").font(Brand.sans(Brand.TextSize.body)).foregroundStyle(Brand.ok)
                    .frame(maxWidth: .infinity)
                    .padding(.top, Brand.Spacing.pairingTop)
                if let note = setup.pairCheckNote {
                    Sentence(note)
                    HStack(spacing: Brand.Spacing.s) {
                        Chip(words: setup.checkingPair ? "Checking…" : "Try again") {
                            Task { await setup.retryAddressAfterPair() }
                        }
                        .disabled(setup.checkingPair)
                        Chip(words: "Continue") { setup.finish() }
                            .disabled(setup.checkingPair)
                    }
                }
            } else {
                code
                if mode == .firstPhone, setup.qr != nil {
                    HStack(spacing: Brand.Spacing.row) {
                        Spinner()
                        Text(setup.checkingPair ? "Checking pairing…" : "Waiting for your phone…").font(
                            Brand.sans(Brand.TextSize.line)
                        ).foregroundStyle(
                            Brand.muted)
                        Chip(words: "Check again") { Task { await setup.checkPhone() } }.disabled(setup.checkingPair)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Sentence(
                        setup.pairCheckNote
                            ?? (setup.addressFollowsPair
                                ? "After pairing, you can choose your Life web address."
                                : "Once paired, setup finishes automatically."))
                }
                if !setup.pairingCode.isEmpty {
                    (Text("Pairing code: ").font(Brand.sans(Brand.TextSize.line)).foregroundColor(Brand.muted)
                        + Text(setup.pairingCode).font(Brand.mono(Brand.TextSize.body)).foregroundColor(Brand.fg))
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: mode == .app ? .center : .leading)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The QR while a code shows, a spinner while one comes, else why there's none and the chip that shows one.
    @ViewBuilder private var code: some View {
        if let qr = setup.qr {
            QRCode(image: qr).frame(maxWidth: .infinity)
        } else if setup.loadingCode {
            HStack(spacing: Brand.Spacing.row) {
                Spinner()
                Text("Preparing pairing code…").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(
                    Brand.muted)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Brand.Spacing.xxl)
        } else {
            VStack(spacing: Brand.Spacing.row) {
                if let why = setup.pairingWhy {
                    Text(why).font(Brand.sans(Brand.TextSize.heading)).foregroundStyle(Brand.flag)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("Check that Life is running on this Mac, then try again.")
                        .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                } else if setup.codeExpired {
                    Text("Code expired after 5 minutes.").font(Brand.sans(Brand.TextSize.heading))
                        .foregroundStyle(Brand.muted)
                }
                Chip(
                    words: setup.pairingWhy != nil
                        ? "Try again" : setup.codeExpired ? "Show a new code" : "Show the code"
                ) {
                    setup.showCode()
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Brand.Spacing.pageVertical)
        }
    }
}

private extension Setup.PairMode {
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
        case .app: "Scan with Life on your iPhone. Any other app takes the connector address, then the pairing code."
        case .paired: "Life goes on from there."
        }
    }
}
