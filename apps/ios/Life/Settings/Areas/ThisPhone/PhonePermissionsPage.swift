import AVFoundation
import Intents
import LifeNavigation
import LifeOnboarding
import LifeThreadState
import LifeUI
import SwiftUI

/// What opens over the phone's settings, one sheet at a time.
enum PhoneSheet {
    case permissions
    case newPhone
    case signIn(source: String, label: String)
    case removeNetwork(source: String, label: String)
}

struct PhoneSheetView: View {
    let sheet: PhoneSheet
    let close: () -> Void

    var body: some View {
        switch sheet {
        case .permissions:
            PhonePermissionsView()
                .sheetScroll { SheetHeader(title: "Permissions", close: close) }
                .fittedSheet()
        case .newPhone: NewPhoneSheet(close: close)
        case .signIn(let source, let label): NetworkSignIn(source: source, label: label, close: close)
        case .removeNetwork(let source, let label): RemoveNetworkSheet(source: source, label: label, close: close)
        }
    }
}

/// The same, where an alert's fix or setup lands on it as a page.
struct PhonePermissionsPage: View {
    var body: some View {
        SettingsPageScaffold(title: "Permissions") { PhonePermissionsView() }
    }
}

extension PermissionsStore {
    /// What iOS says of each now; none before it answered once.
    func lines(hasNoPendant: Bool) -> PhonePermissions {
        guard hasRead else { return PhonePermissions([]) }
        return PhonePermissions(
            PhoneServices.permissions.compactMap { permission in
                status(permission, hasNoPendant: hasNoPendant).map { PhonePermissions.Line(permission, $0) }
            })
    }

    /// Nil: this device has none of it.
    private func status(_ permission: PhonePermission, hasNoPendant: Bool) -> Status? {
        switch permission {
        case .notifications: notifications
        case .microphone: microphone
        case .location: location
        case .bluetooth: hasNoPendant ? .skipped : bluetooth
        case .health: AppleHealthReader.isAvailable ? appleHealth : nil
        case .camera:
            switch AVCaptureDevice.authorizationStatus(for: .video) {
            case .authorized: .allowed
            case .denied, .restricted: .off
            default: .notAsked
            }
        case .focus:
            switch INFocusStatusCenter.default.authorizationStatus {
            case .authorized: .allowed
            case .denied, .restricted: .off
            default: .notAsked
            }
        case .alarms:
            alarmStatus
        case .liveActivities:
            liveActivityStatus
        }
    }

    static func kind(_ permission: PhonePermission) -> Kind? {
        switch permission {
        case .notifications: .notifications
        case .microphone: .microphone
        case .location: .location
        case .health: .appleHealth
        case .bluetooth, .camera, .focus, .alarms, .liveActivities: nil
        }
    }
}

private struct PhonePermissionsView: View {
    @Environment(AppleHealthReader.self) private var appleHealth
    @Environment(SyncStore.self) private var sync
    @Environment(LifeThread.self) private var thread
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.scenePhase) private var scenePhase
    /// The app's own, so setup hears of his Allow here.
    private var permissions: PermissionsStore { onboarding.permissions }
    /// Focus is no kind of the store's: its row asks iOS itself.
    @State private var focus = RowState.known

    var body: some View {
        // Read here, so iOS's answer redraws the lines too.
        let focus = focus
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            PhonePermissionsLook(
                all: permissions.lines(hasNoPendant: onboarding.effectiveHasNoPendant),
                asks: { $0 == .focus ? focus : PermissionsStore.kind($0).flatMap { permissions.asks[$0] } ?? .known },
                ask: ask
            ) {
                openAppSettings(at: $0.map(MacSettingsPane.init) ?? .privacy)
            }
            // The steps left are the phone's: on the Mac its own permissions stand here.
            if PhoneServices.needsPhoneSetup { SkipSetupStep(place: .page(.phone(.permissions))) }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await permissions.refresh(noting: thread)
        }
    }

    private func ask(_ permission: PhonePermission) {
        if permission == .focus {
            askFocus()
            return
        }
        guard let kind = PermissionsStore.kind(permission) else { return }
        Task {
            // Focus has its own row here, so Notifications asks for notifications only.
            await permissions.ask(kind, pick: kind == .notifications ? 1 : 0)
            if kind == .appleHealth { await appleHealth.sync(sync.client) }
        }
    }

    private func askFocus() {
        focus = .saving
        Task {
            let status = await INFocusStatusCenter.default.requestAuthorization()
            focus =
                status == .notDetermined
                ? .refused(DestinationCopy.systemDidNotAsk) : .known
        }
    }
}

/// How it looks: what is missing with a dashed ring and the way to allow it, the rest quiet.
private struct PhonePermissionsLook: View {
    let all: PhonePermissions
    var asks: (PhonePermission) -> RowState = { _ in .known }
    let ask: (PhonePermission) -> Void
    /// For one permission, or nil for them all.
    let openSettings: (PhonePermission?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(all.lead(device: DestinationCopy.permissionsHolder)).font(.titleLight)
                .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(all.lines) {
                    PhonePermissionRow(line: $0, state: asks($0.permission), ask: ask, openSettings: openSettings)
                }
            }
            // A missing row carries its own way out.
            if !all.needsSettings {
                Button(DestinationCopy.openSettings) { openSettings(nil) }.buttonStyle(.pill(.quiet))
            }
            if let aside = PhoneServices.permissionsAside { SettingsAside(text: aside) }
        }
        .motion(Motion.standard, value: all)
    }
}

private struct PhonePermissionRow: View {
    let line: PhonePermissions.Line
    let state: RowState
    let ask: (PhonePermission) -> Void
    let openSettings: (PhonePermission?) -> Void
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            layout {
                HStack(spacing: Metrics.Spacing.m) {
                    disc
                    SettingsRowWords(title: line.permission.gain, detail: line.words, isFlagged: line.isMissing)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("pendant.settings.\(line.permission.rawValue)")
                if line.canAsk {
                    Button("Allow") { ask(line.permission) }
                        .buttonStyle(.pill(.quiet, size: .compact, isBusy: state == .saving)).fixedSize()
                        .disabled(state == .saving)
                        .accessibilityLabel("Allow \(line.permission.name)")
                } else if line.isMissing {
                    Button("Settings") { openSettings(line.permission) }
                        .buttonStyle(.pill(.quiet, size: .compact)).fixedSize()
                        .accessibilityLabel("Allow \(line.permission.name) in \(DestinationCopy.settings)")
                } else if line.status == .allowed {
                    Glyph(.tick).foregroundStyle(Palette.ok)
                }
            }
            if case .refused(let why) = state { SettingsFailure(text: why) }
        }
        .frame(minHeight: Metrics.Settings.row)
    }

    private var disc: some View {
        Glyph(line.permission.mark, size: 22)
            .foregroundStyle(line.isMissing ? Palette.flag : Palette.fg)
            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            .background { if !line.isMissing { Circle().fill(Palette.tint) } }
            .overlay {
                if line.isMissing {
                    Circle().strokeBorder(
                        Palette.flag, style: StrokeStyle(lineWidth: Metrics.Settings.missingRing, dash: [5, 4]))
                }
            }
    }
}

extension PhonePermission {
    var mark: Glyph.Mark {
        switch self {
        case .notifications: .bell
        case .microphone: .mic
        case .location: .pin
        case .bluetooth: .pendant
        case .camera: .camera
        case .health: .heart
        case .focus: .moon
        case .alarms: .bell
        case .liveActivities: .clock
        }
    }
}

#if DEBUG
    private func permissionsSample(_ lines: [PhonePermissions.Line], asks: RowState = .known) -> some View {
        ScrollView {
            PhonePermissionsLook(
                all: PhonePermissions(lines), asks: { _ in asks }, ask: { _ in /* made up */ },
                openSettings: { _ in /* made up */ }
            )
            .padding(Metrics.gutter)
        }
        .background(Palette.raised)
    }

    private let everyPermission = PhonePermission.allCases.map { PhonePermissions.Line($0, .allowed) }

    #Preview("Permissions: some missing") {
        permissionsSample([
            .init(.microphone, .notAsked), .init(.location, .limited(.whileOpen)), .init(.bluetooth, .off),
            .init(.notifications, .allowed), .init(.camera, .notAsked), .init(.health, .asked),
        ])
    }
    #Preview("Permissions: iOS didn’t ask") {
        permissionsSample(
            [.init(.microphone, .notAsked)],
            asks: .refused(DestinationCopy.systemDidNotAsk))
    }
    #Preview("Permissions: all allowed") { permissionsSample(everyPermission) }
    #Preview("Permissions: not read yet") { permissionsSample([]) }
    #Preview("Permissions: some missing, dark, largest text") {
        permissionsSample([.init(.location, .off), .init(.notifications, .allowed)])
            .preferredColorScheme(.dark).dynamicTypeSize(.accessibility5)
    }
#endif
