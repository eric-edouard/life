import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Where what his computer has to say reaches him: alerts by themselves, and the nightly report by email if he wants.
struct ComputerAlertsPage: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    /// The choice being saved.
    @State private var saving: String?
    @State private var failure: String?
    /// His tap while Google was missing, carried out once that sign-in is done.
    @State private var waitingTap = NightlyReport.WaitingTap()

    private static let offID = "off"

    private var isSigningIn: Bool {
        door.shown.contains { if case .settings(.setupStep) = $0.what { true } else { false } }
    }

    private var setting: Setting? { settings.value?.setting(SettingsMap.nightlyReport) }

    var body: some View {
        let report = settings.value?.nightlyReport
        let chosen = setting?.value.text
        PicturePage(title: "Computer alerts") {
            if let report {
                AlertsPicture(report: report, isEmailed: chosen != nil)
            } else if settings.value == nil {
                ReadWait(state: settings[""])
            } else {
                Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
            }
        } choices: {
            if let report, let setting {
                VStack(spacing: Metrics.Spacing.s) {
                    ForEach(report.choices(chosen: chosen)) { choice in
                        let standing = choice.isChosen ? report.standing(chosen: choice.id) : nil
                        ChoiceTile(
                            title: "By email", detail: choice.detail, note: standing?.words,
                            isFlagged: standing?.isFlagged == true, isChosen: choice.isChosen,
                            isSaving: saving == choice.id
                        ) { take(choice, setting) }
                        // Google unread, and email off: there is no account to turn on.
                        .disabled(choice.act == .nothing && !choice.isChosen)
                    }
                    ChoiceTile(
                        title: "Off", detail: "It stays on your computer", isChosen: chosen == nil,
                        isSaving: saving == Self.offID
                    ) {
                        waitingTap.drop()
                        if chosen != nil { save(.null, as: Self.offID, setting) }
                    }
                }
                .disabled(saving != nil || reachability.isOutOfReach)
                SettingsFailure(text: failure)
            }
        }
        .task { await settingsActions.refreshSettings() }
        .onChange(of: isSigningIn) { _, isSigningIn in
            if !isSigningIn, waitingTap.id != nil { finishTurningOn() }
        }
    }

    private func take(_ choice: NightlyReport.Choice, _ setting: Setting) {
        waitingTap.drop()
        switch choice.act {
        case .turnOn(let address): save(.string(address), as: choice.id, setting)
        case .signIn(let again):
            if !choice.isChosen { waitingTap.hold(choice, over: settings.value?.nightlyReport) }
            door.open(.settings(.setupStep(.init(id: "google", asksAgain: again))), zoom: .system)
        case .nothing: break
        }
    }

    /// The sign-in closed: done, his tap is carried out for the account it made ready, unless he tapped anything since.
    private func finishTurningOn() {
        let tap = waitingTap.id
        Task {
            await settingsActions.refreshSettings()
            guard let address = waitingTap.take(tap, settings.value?.nightlyReport), let setting
            else { return }
            save(.string(address), as: address, setting)
        }
    }

    private func save(_ value: SettingValue, as id: String, _ setting: Setting) {
        guard saving == nil else { return }
        (saving, failure) = (id, nil)
        Task {
            // The tile names the address it goes to: his tap is his yes.
            failure = await settingsActions.changeSetting(setting, confirmed: true) { _ in value }.refusal
            saving = nil
        }
    }
}

/// His phone with an alert on it and the report as a letter, each over where it reaches him.
private struct AlertsPicture: View {
    let report: NightlyReport
    let isEmailed: Bool

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            Canvas { context, size in
                var context = context
                context.scaleBy(x: size.width / 200, y: size.height / 104)
                Self.phone(in: context)
                Self.letter(in: context, isEmailed: isEmailed)
            }
            .aspectRatio(200 / 104, contentMode: .fit)
            .accessibilityHidden(true)
            HStack(alignment: .top, spacing: Metrics.Spacing.zero) {
                place("Alerts", report.alertsOn == .phone ? "On your phone" : "On your computer")
                place("Nightly report", isEmailed ? "By email" : "On your computer")
            }
        }
        // Each drawing is centred in its half, over its words.
        .frame(maxWidth: Metrics.Settings.finishLaptop)
        .frame(maxWidth: .infinity)
        .motion(Motion.standard, value: isEmailed)
    }

    private func place(_ name: String, _ words: String) -> some View {
        VStack(spacing: Metrics.Spacing.optical) {
            Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
            Text(words).font(.line).foregroundStyle(Palette.muted)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private static func phone(in context: GraphicsContext) {
        var context = context
        context.translateBy(x: 5, y: 0)
        context.block(CGRect(x: 22, y: 10, width: 46, height: 88), radius: 11, Palette.tile)
        context.block(CGRect(x: 28, y: 28, width: 34, height: 17), radius: 5, Palette.flag)
        context.block(CGRect(x: 32, y: 33, width: 20, height: 2.5), radius: 1.25, Palette.on)
        context.block(CGRect(x: 32, y: 38, width: 13, height: 2.5), radius: 1.25, Palette.on)
    }

    /// The report out of its envelope; faded while no email goes.
    private static func letter(in context: GraphicsContext, isEmailed: Bool) {
        var context = context
        context.translateBy(x: 11, y: 0)
        context.opacity = isEmailed ? 1 : Metrics.Opacity.notSent
        context.block(CGRect(x: 98, y: 24, width: 82, height: 60), radius: 9, Palette.tile)
        context.block(CGRect(x: 108, y: 8, width: 62, height: 56), radius: 4, Palette.paper)
        context.block(CGRect(x: 115, y: 16, width: 30, height: 4), radius: 2, Palette.fg)
        for (index, width) in ([48, 42, 46] as [CGFloat]).enumerated() {
            context.block(
                CGRect(x: 115, y: 26 + CGFloat(index) * 6, width: width, height: 2.5), radius: 1.25, Palette.muted)
        }
        var front = Path()
        front.move(to: CGPoint(x: 98, y: 46))
        front.addLine(to: CGPoint(x: 139, y: 69))
        front.addLine(to: CGPoint(x: 180, y: 46))
        front.addArc(
            center: CGPoint(x: 171, y: 75), radius: 9, startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false
        )
        front.addArc(
            center: CGPoint(x: 107, y: 75), radius: 9, startAngle: .degrees(90), endAngle: .degrees(180),
            clockwise: false)
        front.closeSubpath()
        context.fill(front, with: .color(Palette.frame))
    }
}

/// One of the page's choices, ticked when it is the one.
private struct ChoiceTile: View {
    let title: String
    let detail: String
    var note: String?
    var isFlagged = false
    let isChosen: Bool
    let isSaving: Bool
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            HStack(spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
                    Text(detail).font(.line).foregroundStyle(Palette.muted)
                    if let note {
                        Text(note).font(.line).foregroundStyle(isFlagged ? Palette.flag : Palette.muted)
                    }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                if isSaving {
                    StateGlyph.busy
                } else if isChosen {
                    (isFlagged ? StateGlyph.flag : .ok).accessibilityHidden(true)
                }
            }
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, minHeight: Metrics.Settings.row)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius, style: .continuous))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}

#if DEBUG
    extension ComputerAlertsPage {
        fileprivate static func sample(_ report: String, account value: String = "null") -> some View {
            ComputerAlertsPage().areaPreview([SettingsMap.nightlyReport: value], nightlyReport: report)
        }
    }

    #Preview("Computer alerts, off") {
        ComputerAlertsPage.sample(#"{"accounts":[{"address":"ines@example.com","canSend":true}],"alertsOn":"phone"}"#)
    }
    #Preview("Computer alerts, by email, dark") {
        ComputerAlertsPage.sample(
            #"{"accounts":[{"address":"ines@example.com","canSend":true}],"alertsOn":"phone","last":{"state":"sent","at":"2026-12-28T04:32:00.000Z"}}"#,
            account: #""ines@example.com""#
        ).preferredColorScheme(.dark)
    }
    #Preview("Computer alerts, signed out") {
        ComputerAlertsPage.sample(
            #"{"accounts":[],"alertsOn":"computer","last":{"state":"failed","at":"2026-12-28T04:32:00.000Z","needsSignIn":true}}"#,
            account: #""ines@example.com""#
        )
    }
    #Preview("Computer alerts, no Google, largest text") {
        ComputerAlertsPage.sample(#"{"accounts":[],"alertsOn":"phone"}"#).dynamicTypeSize(.accessibility5)
    }
#endif
