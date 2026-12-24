import LifeUI
import LifeWire
import SwiftUI

/// Where an assistant (Claude, ChatGPT, any MCP client) adds Life, as `read_settings` gives it (`connectorAddress`):
/// the address with its copy button, and a one-use pairing code minted from this phone (`mint_pairing_code`). With no
/// web address yet, says assistants can't reach Life yet.
struct ConnectorAddress: View {
    let address: URL?
    @Environment(LifeStore.self) private var life: LifeStore
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize: DynamicTypeSize
    @State private var minted: MintedPairingCode?
    @State private var isMinting: Bool = false
    @State private var failure: String?

    var body: some View {
        Part(
            title: "Connect an assistant",
            empty: address == nil ? "Life has no web address yet, so assistants can’t reach it." : nil,
            caption: address == nil
                ? nil
                : "Add it as a connector in Claude, ChatGPT or any MCP app, then approve it with a one-use pairing code."
        ) {
            if let address {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    RowGroup {
                        Row(title: address.absoluteString) {
                            CopyButton(text: address.absoluteString, label: "Copy address")
                        }
                        .textSelection(.enabled)
                        if let minted { codeRow(minted) }
                    }
                    Button(minted == nil ? "Get a pairing code" : "Get a new code") { mint() }
                        .buttonStyle(.pill(.quiet, size: .row, isBusy: isMinting))
                        .disabled(life.isOutOfReach)
                        .accessibilityIdentifier(AID.pairingCodeMint)
                        .padding(.horizontal, Metrics.gutter)
                    if let failure {
                        Text(failure).font(.line).foregroundStyle(Palette.flag)
                            .padding(.horizontal, Metrics.gutter)
                    }
                }
                .motion(Motion.standard, value: minted)
                .motion(Motion.standard, value: failure)
            }
        }
    }

    private func codeRow(_ minted: MintedPairingCode) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            codeContent(minted, at: life.now())
        }
    }

    private func codeContent(_ minted: MintedPairingCode, at now: Date) -> some View {
        let expired: Bool = minted.isExpired(at: now)
        let expiryLine: String =
            if let countdown = minted.countdownText(at: now) {
                "Expires at \(minted.expiresAt.formatted(date: .omitted, time: .shortened)) · \(countdown) left"
            } else {
                "Code expired"
            }
        let words = VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(verbatim: minted.code)
                .font(.pairingCode)
                .tracking(Metrics.Spacing.xs)
                .foregroundStyle(expired ? Palette.muted : Palette.fg)
                .opacity(expired ? Metrics.Opacity.faded : 1)
                .textSelection(.enabled)
                .accessibilityIdentifier(AID.pairingCodeValue)
            Text(expiryLine)
                .font(.monoTime)
                .foregroundStyle(Palette.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        return Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    words
                    if !expired {
                        CopyButton(text: minted.code, label: "Copy pairing code", expiresAt: minted.expiresAt)
                    }
                }
            } else {
                HStack(spacing: Metrics.Spacing.m) {
                    words
                    if !expired {
                        CopyButton(text: minted.code, label: "Copy pairing code", expiresAt: minted.expiresAt)
                    }
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
    }

    private func mint() {
        isMinting = true
        failure = nil
        Task {
            let result: (code: MintedPairingCode?, failure: String?) = await life.mintPairingCode()
            if let code = result.code { minted = code }
            failure = result.failure
            isMinting = false
        }
    }
}
