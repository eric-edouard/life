import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Invisible principal-toolbar anchor that reports the exact native header center and available width between
/// Settings and Pendant without drawing a second glass surface.
struct MainSessionHeaderAnchor: View {
    @Binding var frame: CGRect

    var body: some View {
        Color.clear
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
            .accessibilityHidden(true)
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .global)
            } action: {
                if $0.width > 0 && $0.height > 0 { frame = $0 }
            }
    }
}

/// Hosts the single expanding Liquid Glass session pill above the Life tab's `NavigationStack` so it stays centered
/// in the native header when collapsed and grows downward in place into one continuous glass shape when expanded,
/// without clipping in `UINavigationBar`, moving the thread, or disturbing top scroll-edge blur.
struct MainSessionPillHost: ViewModifier {
    let anchor: CGRect
    let isVisible: Bool
    @Binding var isExpanded: Bool

    @Environment(LifeStore.self) private var life
    @Environment(LifeThread.self) private var thread
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var containerFrame: CGRect = .zero

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .global)
            } action: {
                containerFrame = $0
            }
            .onChange(of: isVisible) { _, visible in
                if !visible && isExpanded { isExpanded = false }
            }
            .overlay(alignment: .top) {
                if isVisible {
                    ZStack(alignment: .top) {
                        if isExpanded {
                            Color.clear
                                .contentShape(.rect)
                                .ignoresSafeArea()
                                .onTapGesture {
                                    Motion.animate(Motion.toast) { isExpanded = false }
                                }
                                .accessibilityAddTraits(.isButton)
                                .accessibilityLabel("Dismiss session details")
                        }

                        MainSessionPill(
                            isExpanded: $isExpanded,
                            collapsedMaxWidth: collapsedMaxWidth,
                            expandedWidth: expandedWidth,
                            openModelSettings: {
                                Motion.animate(Motion.toast) { isExpanded = false }
                                door.open(.aiSheet(.model(.askLife)))
                            }
                        )
                        .padding(.top, topOffset)
                    }
                    .ignoresSafeArea(.container, edges: .top)
                }
            }
    }

    private var collapsedMaxWidth: CGFloat {
        if anchor.width > 80 { return anchor.width }
        return max(140, containerFrame.width - 136)
    }

    private var expandedWidth: CGFloat {
        let available = containerFrame.width > 0 ? containerFrame.width - Metrics.Spacing.l * 2 : 320
        return min(max(available, 220), 340)
    }

    private var topOffset: CGFloat {
        guard anchor.height > 0, containerFrame.height > 0 else {
            return Metrics.Spacing.s
        }
        let collapsedHeight: CGFloat = Metrics.tapTarget - Metrics.Spacing.s
        let localCenterY = anchor.midY - containerFrame.minY
        return max(localCenterY - collapsedHeight / 2, Metrics.Spacing.s)
    }
}

/// Approved A: one continuous Liquid Glass pill centered in the native header that grows in place from top center,
/// enclosing the centered model row at top and the context meter, cache status and "Change model" action below.
struct MainSessionPill: View {
    @Binding var isExpanded: Bool
    let collapsedMaxWidth: CGFloat
    let expandedWidth: CGFloat
    let openModelSettings: () -> Void

    @Environment(LifeStore.self) private var life
    @Environment(LifeThread.self) private var thread
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { timeline in
            let model = MainSessionPillPresentation(
                status: thread.mainSession,
                settings: settings.value,
                isCompacting: thread.isCompacting,
                isWorking: thread.canStop,
                isOutOfReach: life.isOutOfReach,
                now: timeline.date
            )
            pillSurface(model)
        }
        // T3 publishes its final projection after the answer, sometimes after
        // the phone's last thread refresh. Reuse the conditional conversation read.
        .task(id: isExpanded) {
            guard isExpanded else { return }
            while !Task.isCancelled {
                if !life.isOutOfReach {
                    _ = await life.refreshItemsChecked(sparingResults: true, onlyNews: true)
                }
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
            }
        }
    }

    private func pillSurface(_ model: MainSessionPillPresentation) -> some View {
        let cornerRadius: CGFloat = isExpanded ? 24 : 20
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return GlassEffectContainer {
            VStack(spacing: isExpanded ? Metrics.Spacing.m : Metrics.Spacing.zero) {
                Button {
                    Haptics.play(.selection)
                    Motion.animate(Motion.toast) { isExpanded.toggle() }
                } label: {
                    headerRow(model)
                        .frame(maxWidth: isExpanded ? .infinity : nil)
                        .frame(minHeight: Metrics.tapTarget - Metrics.Spacing.s)
                        .padding(.horizontal, isExpanded ? Metrics.Spacing.l : Metrics.Spacing.m)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(model.voiceOverLabel)
                .accessibilityHint(isExpanded ? "Collapses session details" : "Shows context and cache details")
                .accessibilityIdentifier(AID.sessionPill)

                if isExpanded {
                    expandedDetails(model)
                        .padding(.horizontal, Metrics.Spacing.l)
                        .padding(.bottom, Metrics.Spacing.l)
                        .appears(
                            reduceMotion ? Motion.fade : .opacity.combined(with: .scale(scale: 0.96, anchor: .top)))
                }
            }
            .padding(.top, isExpanded ? Metrics.Spacing.s : Metrics.Spacing.zero)
            .frame(width: isExpanded ? expandedWidth : nil)
            .frame(maxWidth: isExpanded ? expandedWidth : collapsedMaxWidth)
            .glassEffect(.bar.interactive(), in: shape)
            .clipShape(shape)
        }
        .motion(Motion.toast, value: isExpanded)
        .motion(Motion.standard, value: model.isCompacting)
    }

    @ViewBuilder private func headerRow(_ model: MainSessionPillPresentation) -> some View {
        if model.isCompacting && !isExpanded {
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small)
                    .foregroundStyle(Palette.fg)
                Text("Compacting…")
                    .font(.lineStrong)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(1)
            }
        } else {
            HStack(spacing: Metrics.Spacing.xs) {
                if let driver = model.driver {
                    ProviderMark(driver: driver, size: 14)
                }
                Text(model.modelTitle)
                    .font(.lineStrong)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(1)
                    .layoutPriority(1)
                if let effort = model.effort {
                    Text(effort)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .lineLimit(1)
                }
            }
        }
    }

    private func expandedDetails(_ model: MainSessionPillPresentation) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if model.isCompacting {
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                        .foregroundStyle(Palette.fg)
                    Text("Compacting…")
                        .font(.lineStrong)
                        .foregroundStyle(Palette.fg)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            if let context = model.context {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    HStack(spacing: Metrics.Spacing.s) {
                        Text("Context")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                        Spacer(minLength: Metrics.Spacing.s)
                        Text(context.summary)
                            .font(.lineStrong)
                            .monospacedDigit()
                            .foregroundStyle(Palette.fg)
                            .lineLimit(1)
                    }
                    if let fraction = context.fraction {
                        ProgressBar(value: fraction)
                    }
                }
                .accessibilityElement(children: .combine)
            }

            HStack(spacing: Metrics.Spacing.s) {
                Text("Cache")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                Spacer(minLength: Metrics.Spacing.s)
                Text(model.cacheText)
                    .font(.lineStrong)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(1)
                    .multilineTextAlignment(.trailing)
            }
            .accessibilityElement(children: .combine)

            if let pendingSwitch = model.pendingSwitchText {
                Text(pendingSwitch)
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Button {
                Haptics.play(.selection)
                openModelSettings()
            } label: {
                HStack(spacing: Metrics.Spacing.s) {
                    Glyph(.switchModel, size: 15)
                        .foregroundStyle(Palette.fg)
                    Text("Change model")
                        .font(.lineStrong)
                        .foregroundStyle(Palette.fg)
                }
                .frame(maxWidth: .infinity)
                .frame(minHeight: Metrics.tapTarget)
                .pillFill(Palette.tint)
                .contentShape(.capsule)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            .accessibilityIdentifier(AID.sessionPillChangeModel)
        }
    }
}
