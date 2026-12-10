import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 10, his Life's web address: the random one kept, or his own picked; then the address being made, and its end.
struct AddressStep: View {
    let setup: Setup
    private var picker: WebAddressPicker { setup.address }
    @State private var copied = false

    var body: some View {
        Group {
            if picker.phase == .picking {
                SetupPage(
                    setup: setup,
                    answer: picker.answer,
                    isAnswerOn: picker.canContinue, act: { Task { await picker.pick() } }
                ) { picking }
            } else {
                SetupPage(setup: setup, answer: "Done", isAnswerOn: picker.phase != .making, act: { setup.finish() }) {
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
                statusRow.frame(minHeight: Brand.Size.s34)
            }
        }
        Part(at: 4) {
            VStack(alignment: .leading, spacing: Brand.Spacing.s8) {
                PrivacyLine(
                    "Anyone can see this address: it’s listed in public certificate logs. Pick something that isn’t your full name.",
                    symbol: "eye")
                PrivacyLine(
                    "You pick it once. Changing it later means connecting Claude and ChatGPT again.", symbol: "link")
                Text("Have a domain of your own? You can use it later, in Settings.")
                    .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.faint)
            }
            .frame(maxWidth: Brand.Size.s560, alignment: .leading)
        }
    }

    /// The name the gateway keeps for this Mac; its ten places while the gateway hasn't said it.
    @ViewBuilder private var randomName: some View {
        if let shown = picker.shown { Text(shown) } else { Text("··········").foregroundStyle(Brand.faint) }
    }

    @ViewBuilder private var statusRow: some View {
        HStack(spacing: Brand.Spacing.s10) {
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
                        Chip(words: copied ? "Copied" : "Copy") { copy(address) }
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
                VStack(alignment: .leading, spacing: Brand.Spacing.s12) {
                    StepLine(number: 1, words: "Name kept for this Mac", state: state(.name, after: nil))
                    StepLine(
                        number: 2, words: "Certificate", wait: "under a minute",
                        state: state(.certificate, after: .name))
                    StepLine(
                        number: 3, words: "Reachable from Claude and ChatGPT",
                        state: state(.reachable, after: .certificate))
                }
                .padding(.top, Brand.Spacing.s4)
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
        copied = true
        Task {
            do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
            copied = false
        }
    }
}

/// The address's block (the design's `.plate`): the tile colour, the panel's radius, its two rows 14 apart.
private struct Plate<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s14) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, Brand.Spacing.s26)
            .padding(.bottom, Brand.Spacing.s22)
            .padding(.horizontal, Brand.Spacing.s24)
            .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.panel))
            .padding(.top, Brand.Spacing.s10)
    }
}

/// The address on one line: `https://` small and muted, the name large, the domain muted beside it.
private struct AddressLine<Name: View>: View {
    let suffix: String
    @ViewBuilder let name: Name

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.s0) {
            Text("https://").font(Brand.sans(Brand.TextSize.body, Brand.Weight.s500)).foregroundStyle(Brand.muted)
                .padding(
                    .trailing, Brand.Spacing.s2)
            name.font(Brand.sans(Brand.TextSize.onboardingTitle, Brand.Weight.s600))
            Text(suffix).font(Brand.sans(Brand.TextSize.onboardingTitle, Brand.Weight.s500)).foregroundStyle(
                Brand.muted)
        }
        .tracking(Brand.Size.sminus0_3)
        .lineLimit(1)
        .minimumScaleFactor(0.6)
    }
}

extension AddressLine where Name == Text {
    /// A whole address the helper gave: its name drawn large between the scheme and the domain it already says.
    init(address: String, suffix: String) {
        let host = URL(string: address)?.host() ?? address
        self.init(suffix: suffix) { Text(host.components(separatedBy: ".").first ?? host) }
    }
}

/// The name as a field, in the address's own face: as wide as what he typed, a line under it that turns sage when the
/// name is free and coral when it can't be his.
private struct NameField: View {
    let picker: WebAddressPicker
    @FocusState private var focused: Bool

    var body: some View {
        TextField(
            "", text: Binding(get: { picker.name }, set: { picker.type($0) }),
            prompt: Text("your-name").foregroundStyle(Brand.faint)
        )
        .textFieldStyle(.plain)
        .focused($focused)
        .fixedSize()
        .overlay(alignment: .bottom) {
            Brand.pill.fill(rule).frame(height: Brand.Size.s2).offset(y: Brand.Size.s4).animation(
                Brand.Motion.fast, value: picker.check)
        }
        .accessibilityLabel("Your name for the address")
        .onAppear { focused = true }
        .onExitCommand { picker.keepShown() }
    }

    private var rule: Color {
        switch picker.check {
        case .answered(.free): Brand.ok
        case .answered: Brand.flag
        default: Brand.glass
        }
    }
}

/// One line of where the name stands: a sage tick when it's good, coral when it can't be, muted otherwise.
private struct StatusLine: View {
    enum Tone { case ok, bad, quiet }
    let tone: Tone
    let words: String
    init(_ tone: Tone, _ words: String) {
        self.tone = tone
        self.words = words
    }

    var body: some View {
        HStack(spacing: Brand.Spacing.s8) {
            if tone == .ok {
                Image(systemName: "checkmark")
                    .font(Brand.system(size: Brand.FontSize.s9, weight: .bold))
                    .foregroundStyle(Brand.on)
                    .frame(width: Brand.Size.s18, height: Brand.Size.s18)
                    .background(Brand.ok, in: Circle())
            }
            Text(words)
                .font(Brand.sans(Brand.TextSize.line, tone == .ok ? 600 : 450))
                .foregroundStyle(tone == .ok ? Brand.fg : tone == .bad ? Brand.flag : Brand.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .transition(.opacity)
    }
}

/// A chip with no fill: the quiet way back to the random name.
private struct QuietChip: View {
    let words: String
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Text(words).font(Brand.sans(Brand.TextSize.line, Brand.Weight.s600)).foregroundStyle(Brand.muted).padding(
                .horizontal, Brand.Spacing.s6
            )
            .frame(
                height: Brand.Size.s34)
        }
        .buttonStyle(.plain)
    }
}
