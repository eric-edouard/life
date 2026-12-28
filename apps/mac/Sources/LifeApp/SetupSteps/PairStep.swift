import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 9, pairing: on first setup, where to get the phone app and the QR to pair his phone (closing once it pairs);
/// reopened from `Pair an app…`, the QR and pairing code for a phone or any app he connects.
struct PairStep: View {
    let setup: Setup
    @State private var installPlatform: PhonePlatform?

    private enum PhonePlatform { case iphone, android }

    private var mode: Setup.PairMode { setup.pairMode }

    var body: some View {
        SetupPage(
            setup: setup,
            answer: mode == .firstPhone ? "Pair later" : nil,
            isAnswerOn: !setup.checkingPair,
            isAnswerCream: false,
            act: { setup.pairLater() }
        ) {
            Part(at: 0) { Question(mode.title) }
            Part(at: 1) { Lead(mode.lead) }
            Part(at: 2) {
                switch mode {
                case .app:
                    VStack(alignment: .leading, spacing: Brand.Spacing.l) {
                        connector
                        scan
                    }
                case .firstPhone, .paired:
                    VStack(alignment: .leading, spacing: Brand.Spacing.l) {
                        scan
                        install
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

    /// Where the phone app comes from, tucked below the QR so scanning stays centered and immediate.
    private var install: some View {
        DisclosureGroup("Need the phone app?") {
            VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                Sentence("Choose your device for installation instructions.")
                HStack(spacing: Brand.Spacing.s) {
                    platformButton("iPhone", platform: .iphone)
                    platformButton("Android", platform: .android)
                }
                if let installPlatform {
                    Sentence(
                        installPlatform == .iphone
                            ? "Install Life on your iPhone from TestFlight using the link or invite from the person who gave you Life, then open Life and scan the code above."
                            : "Install Life on your Android phone using the download link or invite from the person who gave you Life, then open Life and scan the code above."
                    )
                }
            }
            .padding(.top, Brand.Spacing.xs)
        }
        .font(Brand.sans(Brand.TextSize.line))
        .foregroundStyle(Brand.muted)
    }

    private func platformButton(_ title: String, platform: PhonePlatform) -> some View {
        let selected = installPlatform == platform
        return Button {
            installPlatform = platform
        } label: {
            Text(title)
                .font(Brand.sans(Brand.FontSize.small, Brand.Weight.semibold))
                .foregroundStyle(selected ? Brand.on : Brand.fg)
                .padding(.horizontal, Brand.Spacing.m)
                .frame(height: Brand.Size.compactControlHeight)
                .background(selected ? Brand.fg : Brand.tint, in: Brand.pill)
                .padding(.vertical, Brand.Spacing.xs)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// The QR the phone scans (auto-shown for 5 minutes) and the pairing code any app asks for; on first setup, also
    /// waits for the phone to pair.
    private var scan: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.row) {
            if mode == .paired {
                Text("✓ Paired").font(Brand.sans(Brand.TextSize.body)).foregroundStyle(Brand.ok)
                    .frame(maxWidth: .infinity)
                    .padding(.top, Brand.Spacing.pairingTop)
            } else {
                code
                if !setup.pairingCode.isEmpty {
                    HStack(spacing: Brand.Spacing.s) {
                        Spacer(minLength: Brand.Size.none)
                        (Text("Pairing code: ").font(Brand.sans(Brand.TextSize.line)).foregroundColor(Brand.muted)
                            + Text(setup.pairingCode).font(Brand.mono(Brand.TextSize.body)).foregroundColor(Brand.fg))
                            .textSelection(.enabled)
                        CopyChip(text: setup.pairingCode)
                        Spacer(minLength: Brand.Size.none)
                    }
                }
                if mode == .firstPhone, setup.qr != nil {
                    HStack(spacing: Brand.Spacing.row) {
                        Spinner()
                        Text(setup.checkingPair ? "Checking pairing…" : "Waiting for your phone…").font(
                            Brand.sans(Brand.TextSize.line)
                        ).foregroundStyle(
                            Brand.muted)
                        Spacer(minLength: Brand.Spacing.s)
                        Chip(words: "Check again") { Task { await setup.checkPhone() } }.disabled(setup.checkingPair)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Sentence(
                        setup.pairCheckNote
                            ?? "Once paired, Life sets up your web address in the background."
                    )
                    if setup.isPairLate { late }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// What to check once a code has shown for three minutes and no phone paired.
    private var late: some View {
        Tile {
            Sentence(
                Text("Not paired yet.").font(Brand.sans(Brand.TextSize.body, Brand.Weight.bold))
                    + Text(" Check that:"))
            Sentence("•  Life is open on your phone and you scanned this code from it")
            Sentence("•  The app says it’s connected to this Mac")
            Sentence("•  The code is less than 5 minutes old")
            HStack(spacing: Brand.Spacing.s) {
                Chip(words: "New code") { setup.showCode() }
                Chip(words: "Skip, pair later from the menu bar") { setup.pairLater() }
            }
        }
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
        case .firstPhone: "Now your phone"
        case .app: "Pair an app"
        case .paired: "Your phone is in"
        }
    }

    var lead: String {
        switch self {
        case .firstPhone: "Open Life on your phone and scan this code."
        case .app: "Scan with Life on your phone. Any other app takes the connector address, then the pairing code."
        case .paired: "Life goes on from there."
        }
    }
}
