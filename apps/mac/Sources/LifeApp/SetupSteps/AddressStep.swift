import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Settings-only web address page: shows the current address, allows a one-time rename of a random address via
/// `changeWebAddress`, or picks before registration.
struct AddressStep: View {
    let setup: Setup
    private var picker: WebAddressPicker { setup.address }

    private func pick() { Task { await picker.pick() } }

    private var showsExpired: Bool {
        picker.isExpired
            && picker.pendingName == nil
            && picker.phase != .making
            && picker.phase != .waiting
            && !(picker.canChange && (picker.isOwn || picker.refused != nil) && picker.phase == .picking)
    }

    private var showsPicking: Bool {
        picker.phase == .picking
            && (picker.currentAddress == nil
                || (picker.canChange && picker.pendingName == nil
                    && (!picker.isExpired || picker.isOwn || picker.refused != nil)))
    }

    var body: some View {
        Group {
            if picker.isUnread && picker.phase == .picking {
                SetupPage(setup: setup, answer: "Done", act: { setup.finish() }) { unread }
            } else if showsExpired {
                SetupPage(setup: setup, answer: "Close", isAnswerCream: false, act: { setup.finish() }) { expired }
            } else if showsPicking {
                SetupPage(
                    setup: setup,
                    answer: picker.currentAddress != nil && !picker.isOwn ? "Done" : picker.answer,
                    isAnswerOn: picker.canContinue,
                    act: {
                        if picker.currentAddress != nil && !picker.isOwn {
                            setup.finish()
                        } else {
                            pick()
                        }
                    }
                ) { picking }
            } else {
                SetupPage(
                    setup: setup,
                    answer: "Done",
                    isAnswerOn: picker.phase != .making,
                    act: { setup.finish() }
                ) {
                    after
                }
            }
        }
        .animation(Brand.Motion.standard, value: picker.phase)
        .task { await picker.read() }
    }

    /// The address isn't read yet, or couldn't be: said as it is, never "Ready".
    @ViewBuilder private var unread: some View {
        Part(at: 0) { Mark() }
        Part(at: 1) { Question("Your Life’s web address") }
        Part(at: 2) { Lead("You can close this window and choose an address later from setup.") }
        Part(at: 3) {
            Plate {
                HStack(spacing: Brand.Spacing.row) {
                    if picker.isReading {
                        Spinner().foregroundStyle(Brand.muted)
                        StatusLine(.quiet, "Checking…")
                        Spacer()
                    } else {
                        StatusLine(.bad, "Life couldn’t read the address.")
                        Spacer()
                        Chip(words: "Try again") { Task { await picker.read() } }
                    }
                }
                .frame(minHeight: Brand.Size.controlHeight)
            }
        }
    }

    /// The address's certificate has expired: never claim online or done, never invite copying, and keep controls
    /// steady across checks and read failures.
    @ViewBuilder private var expired: some View {
        Part(at: 0) { Mark() }
        Part(at: 1) { Question("Your web address certificate expired") }
        Part(at: 2) {
            Lead(
                "Remote access is paused until the certificate renews. Life renews it automatically while this Mac is online."
            )
        }
        if let current = picker.currentAddress {
            Part(at: 3) {
                Plate {
                    AddressLine(address: current, suffix: picker.suffix)
                    VStack(alignment: .leading, spacing: Brand.Spacing.m) {
                        HStack(spacing: Brand.Spacing.s) {
                            if picker.isReading {
                                Spinner().foregroundStyle(Brand.muted)
                                StatusLine(.quiet, "Checking…")
                            } else if picker.lastReadFailed {
                                StatusLine(.bad, "Life couldn’t read the address.")
                            } else {
                                StatusLine(.bad, "Certificate expired.")
                            }
                        }
                        .frame(minHeight: Brand.Size.statusSymbol, alignment: .leading)
                        HStack(spacing: Brand.Spacing.row) {
                            Chip(words: "Check again") { Task { await picker.read() } }
                                .disabled(picker.isReading)
                            if picker.canChange {
                                QuietChip(words: "Pick my own") {
                                    picker.phase = .picking
                                    picker.pickOwn()
                                }
                                .disabled(picker.isReading)
                            }
                        }
                        .frame(minHeight: Brand.Size.controlHeight)
                    }
                }
            }
        }
    }

    /// The rename on its way, with the address that works now still at hand.
    @ViewBuilder private func finishing(_ pending: String) -> some View {
        Part(at: 1) { Question("Finishing your new address") }
        Part(at: 2) {
            Lead(
                picker.readyAddress != nil
                    ? "Setting up \(pending)\(picker.suffix) in the background. Your existing address stays active."
                    : "Setting up \(pending)\(picker.suffix) in the background."
            )
        }
        if let current = picker.currentAddress {
            Part(at: 3) {
                Plate {
                    AddressLine(address: current, suffix: picker.suffix)
                    HStack {
                        if let ready = picker.readyAddress {
                            StatusLine(.ok, "Current address.")
                            Spacer()
                            CopyChip(text: ready)
                        } else if picker.isExpired {
                            StatusLine(.bad, "Certificate expired.")
                            Spacer()
                        } else {
                            StatusLine(.quiet, "Certificate isn’t ready yet.")
                            Spacer()
                        }
                    }
                }
            }
        }
    }

    // MARK: - Picking

    @ViewBuilder private var picking: some View {
        Part(at: 0) { Mark() }
        Part(at: 1) { Question("Your Life’s web address") }
        Part(at: 2) {
            Lead(
                picker.currentAddress != nil
                    ? "Claude and ChatGPT reach this Mac here. You can keep this random address or rename it once."
                    : "Claude and ChatGPT reach the Life on this Mac here. It already has one; keep it, or pick a name you’ll recognise."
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
            }
            .frame(maxWidth: Brand.Size.readingWidth, alignment: .leading)
        }
    }

    /// The name the gateway keeps for this Mac; its ten places while the gateway hasn't said it.
    @ViewBuilder private var randomName: some View {
        if let shown = picker.shown { Text(shown) } else { Text("··········").foregroundStyle(Brand.faint) }
    }

    @ViewBuilder private var statusRow: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
            HStack(spacing: Brand.Spacing.row) {
                if let why = picker.refused {
                    StatusLine(.bad, "Couldn’t claim that name: \(why). Pick another.")
                    if !picker.isOwn {
                        Spacer()
                        Chip(words: "Pick my own") { picker.pickOwn() }
                    }
                } else if !picker.isOwn {
                    if picker.currentAddress == nil {
                        StatusLine(.ok, "Ready. Nothing to do.")
                    } else if picker.readyAddress != nil {
                        StatusLine(.ok, "Current address. Nothing to do.")
                    } else {
                        StatusLine(.quiet, "Certificate isn’t ready yet.")
                    }
                    Spacer()
                    if let ready = picker.readyAddress {
                        CopyChip(text: ready)
                    }
                    Chip(words: "Pick my own") { picker.pickOwn() }
                    if picker.canUseRandom {
                        QuietChip(words: "Use random name") { Task { await picker.pickRandom() } }
                    }
                } else {
                    own
                }
            }
            if picker.isOwn, case .answered(.taken(let suggestions)) = picker.check, !suggestions.isEmpty {
                WrapLayout(spacing: Brand.Spacing.s) {
                    ForEach(suggestions.prefix(3), id: \.self) { s in Chip(words: s, small: true) { picker.type(s) } }
                }
            }
        }
    }

    @ViewBuilder private var own: some View {
        let name = picker.name
        switch picker.check {
        case .none:
            StatusLine(.quiet, "3 to 30 letters, numbers or hyphens.")
            Spacer()
            QuietChip(words: picker.keepWords) { picker.keepShown() }
        case .checking:
            Spinner().foregroundStyle(Brand.muted)
            StatusLine(.quiet, "Checking…")
            Spacer()
        case .answered(.free): StatusLine(.ok, "\(name) is free.")
        case .answered(.taken):
            StatusLine(.bad, "Someone has \(name).")
            Spacer()
            QuietChip(words: picker.keepWords) { picker.keepShown() }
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

    @ViewBuilder private func online(_ address: String) -> some View {
        Part(at: 1) { Question("Your Life is online") }
        Part(at: 2) { Lead("Add it to Claude or ChatGPT whenever you like; your phone shows how.") }
        Part(at: 3) {
            Plate {
                AddressLine(address: address, suffix: picker.suffix)
                HStack {
                    StatusLine(.ok, "Secure and reachable.")
                    Spacer()
                    CopyChip(text: address)
                }
            }
        }
    }

    @ViewBuilder private var notReadyYet: some View {
        Part(at: 1) { Question("It finishes by itself") }
        Part(at: 2) {
            Lead(
                "Your address isn’t ready yet, and it’ll show up in Life on its own. Nothing to do; you can close this window."
            )
        }
        if let current = picker.currentAddress {
            Part(at: 3) {
                Plate {
                    AddressLine(address: current, suffix: picker.suffix)
                    HStack(spacing: Brand.Spacing.row) {
                        if picker.isReading {
                            Spinner().foregroundStyle(Brand.muted)
                            StatusLine(.quiet, "Checking…")
                            Spacer()
                        } else {
                            StatusLine(
                                picker.lastReadFailed ? .bad : .quiet,
                                picker.lastReadFailed
                                    ? "Life couldn’t read the address."
                                    : "Certificate isn’t ready yet.")
                            Spacer()
                        }
                        Chip(words: "Check again") { Task { await picker.read() } }
                            .disabled(picker.isReading)
                    }
                    .frame(minHeight: Brand.Size.controlHeight)
                }
            }
        }
    }

    @ViewBuilder private var after: some View {
        Part(at: 0) { Mark() }
        switch picker.phase {
        case .ready(let address):
            online(address)
        case .waiting:
            Part(at: 1) { Question("Waiting on your iPhone") }
            Part(at: 2) {
                Lead(
                    "Life gets the address once your iPhone finishes confirming this Mac. Nothing to do; you can close this window."
                )
            }
        case .later:
            if let pending = picker.pendingName {
                finishing(pending)
            } else if picker.currentAddress != nil && picker.canChange && picker.readyAddress != nil {
                Part(at: 1) { Question("Couldn’t finish the rename yet") }
                Part(at: 2) {
                    Lead("Your existing address still works. You can try again now or come back later.")
                }
                Part(at: 3) {
                    Chip(words: "Try again") { picker.phase = .picking }
                }
            } else {
                notReadyYet
            }
        case .picking:
            if let pending = picker.pendingName {
                finishing(pending)
            } else if let address = picker.readyAddress {
                online(address)
            } else {
                notReadyYet
            }
        case .making:
            if let pending = picker.pendingName {
                finishing(pending)
            } else if let address = picker.readyAddress {
                online(address)
            } else {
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
}
