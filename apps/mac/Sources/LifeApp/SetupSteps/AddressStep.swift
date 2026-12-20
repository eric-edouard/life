import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 10, his Life's web address: the random one kept, or his own picked; then the address being made, and its end.
struct AddressStep: View {
    let setup: Setup
    private var picker: WebAddressPicker { setup.address }

    private func pick() { Task { await picker.pick() } }

    /// True during initial onboarding when pairing still follows the web address step.
    private var advancesToPair: Bool {
        setup.live.contains(.pair) && !setup.paired && setup.supervisor.info?.phonePaired != true
    }

    var body: some View {
        Group {
            if picker.phase == .picking {
                SetupPage(
                    setup: setup,
                    answer: picker.answer,
                    isAnswerOn: picker.canContinue, act: { pick() }
                ) { picking }
            } else {
                SetupPage(
                    setup: setup,
                    answer: advancesToPair ? "Continue" : "Done",
                    isAnswerOn: picker.phase != .making,
                    act: {
                        if advancesToPair { setup.advance() } else { setup.finish() }
                    }
                ) {
                    after
                }
            }
        }
        .animation(Brand.Motion.standard, value: picker.phase)
    }

    // MARK: - Picking

    @ViewBuilder private var picking: some View {
        Part(at: 0) { Mark() }
        Part(at: 1) { Question("Your Life’s web address") }
        Part(at: 2) {
            Lead(
                "Claude and ChatGPT reach the Life on this Mac here. It already has one; keep it, or pick a name you’ll recognise."
            )
        }
        Part(at: 3) {
            Plate {
                AddressLine(suffix: picker.suffix) {
                    if picker.isOwn { NameField(picker: picker) } else { randomName }
                }
                statusRow.frame(minHeight: Brand.Size.controlHeight)
            }
        }
        Part(at: 4) {
            VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                PrivacyLine(
                    "Anyone can see this address: it’s listed in public certificate logs. Pick something that isn’t your full name.",
                    symbol: "eye")
                PrivacyLine(
                    "You pick it once. Changing it later means connecting Claude and ChatGPT again.", symbol: "link")
                Text("Have a domain of your own? You can use it later, in Settings.")
                    .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.faint)
            }
            .frame(maxWidth: Brand.Size.readingWidth, alignment: .leading)
        }
    }

    /// The name the gateway keeps for this Mac; its ten places while the gateway hasn't said it.
    @ViewBuilder private var randomName: some View {
        if let shown = picker.shown { Text(shown) } else { Text("··········").foregroundStyle(Brand.faint) }
    }

    @ViewBuilder private var statusRow: some View {
        HStack(spacing: Brand.Spacing.row) {
            if let why = picker.refused {
                StatusLine(.bad, "Couldn’t claim that name: \(why). Pick another.")
                if !picker.isOwn {
                    Spacer()
                    Chip(words: "Pick my own") { picker.pickOwn() }
                }
            } else if !picker.isOwn {
                StatusLine(.ok, "Ready. Nothing to do.")
                Spacer()
                Chip(words: "Pick my own") { picker.pickOwn() }
            } else {
                own
            }
        }
    }

    @ViewBuilder private var own: some View {
        let name = picker.name
        switch picker.check {
        case .none:
            StatusLine(.quiet, "3 to 30 letters, numbers or hyphens.")
            Spacer()
            QuietChip(words: "Use random name") { picker.keepShown() }
        case .checking:
            Spinner().foregroundStyle(Brand.muted)
            StatusLine(.quiet, "Checking…")
            Spacer()
        case .answered(.free): StatusLine(.ok, "\(name) is free.")
        case .answered(.taken(let suggestions)):
            StatusLine(.bad, "Someone has \(name).")
            Spacer()
            ForEach(suggestions.prefix(3), id: \.self) { s in Chip(words: s) { picker.type(s) } }
        case .answered(.retired): StatusLine(.bad, "\(name) was used before, so it stays retired.")
        case .answered(.blocked(let reason)): StatusLine(.bad, "Not allowed: \(Self.words(reason)).")
        case .answered(.malformed):
            StatusLine(.bad, "Use 3 to 30 letters, numbers or hyphens. Can’t start or end with a hyphen.")
        case .unreachable:
            StatusLine(.quiet, "Couldn’t reach hostedbyme.app to check.")
            Spacer()
            Chip(words: "Try again") { picker.retry() }
            if let shown = picker.shown { QuietChip(words: "Keep \(shown)") { picker.keepShown() } }
        }
    }

    // MARK: - After Continue

    @ViewBuilder private var after: some View {
        Part(at: 0) { Mark() }
        switch picker.phase {
        case .ready(let address):
            Part(at: 1) { Question("Your Life is online") }
            Part(at: 2) { Lead("Add it to Claude or ChatGPT whenever you like; your phone shows how.") }
            Part(at: 3) {
                Plate {
                    AddressLine(address: address, suffix: picker.suffix)
                    HStack {
                        StatusLine(.ok, "Secure and reachable.")
                        Spacer()
                        Chip(words: picker.copied ? "Copied" : "Copy") { copy(address) }
                    }
                }
            }
        case .waiting:
            Part(at: 1) { Question("Waiting on your iPhone") }
            Part(at: 2) {
                Lead(
                    "Life gets the address once your iPhone finishes confirming this Mac. Nothing to do; you can close this window."
                )
            }
        case .later:
            Part(at: 1) { Question("It finishes by itself") }
            Part(at: 2) {
                Lead(
                    "Your address isn’t ready yet, and it’ll show up in Life on its own. Nothing to do; you can close this window."
                )
            }
        case .making, .picking:
            Part(at: 1) { Question("Making it yours") }
            Part(at: 2) { Lead("Under a minute. The window can stay open.") }
            Part(at: 3) { Plate { AddressLine(suffix: picker.suffix) { Text(picker.picked ?? "··········") } } }
            Part(at: 4) {
                VStack(alignment: .leading, spacing: Brand.Spacing.m) {
                    StepLine(number: 1, words: "Name kept for this Mac", state: state(.name, after: nil))
                    StepLine(
                        number: 2, words: "Certificate", wait: "under a minute",
                        state: state(.certificate, after: .name))
                    StepLine(
                        number: 3, words: "Reachable from Claude and ChatGPT",
                        state: state(.reachable, after: .certificate))
                }
                .padding(.top, Brand.Spacing.xs)
            }
        }
    }

    /// A stage's line: passed, running once the one before it passed, or still to come.
    private func state(_ stage: WebAddressPickLine.Stage, after before: WebAddressPickLine.Stage?) -> StepLine.State {
        switch picker.stageState(stage, after: before) {
        case .done: .done
        case .now: .now
        case .later: .later
        }
    }

    /// The relay's reason for refusing a name, in words.
    private static func words(_ reason: WebAddressCheck.Blocked) -> String {
        switch reason {
        case .signIn: "it could pass for a sign-in or bank page"
        case .company: "it names another company"
        case .reserved, .unknown: "Life keeps this name"
        }
    }

    private func copy(_ address: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(address, forType: .string)
        picker.showCopied()
    }
}
