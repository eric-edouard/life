import LifeAppCore
import LifeAppWire
import LifeSettingsUI
import SwiftUI

/// Life's window once it is set up: is it all right, what comes in, where it goes, and what else he could add.
struct OverviewView: View {
    @Bindable var model: OverviewModel
    @Environment(\.accessibilityReduceMotion) private var still

    private var state: OverviewState { model.state ?? .empty }
    /// False on setup's last page and while there is no answer: this Mac alone, before the map opens out of it.
    private var isOpen: Bool { model.notice == nil }
    private var node: OverviewState.Node? { isOpen ? state.node(model.selected) : nil }

    var body: some View {
        ZStack {
            VStack(alignment: .leading, spacing: Brand.Spacing.l) {
                if isOpen { header.transition(.opacity) }
                if isOpen, model.showsActivity {
                    ActivityView(
                        lines: model.lines, isLoading: model.isReadingActivity, hasFailed: model.hasActivityFailed,
                        layer: $model.layer, content: { await model.words(of: $0) },
                        readOn: { await model.readOn($0) }, more: model.readMoreActivity
                    )
                    .transition(.opacity)
                } else if isOpen, model.showsSettings {
                    MacSettingsView(store: model.settingsStore)
                        .transition(.opacity)
                } else {
                    map.transition(.opacity)
                }
            }
            // With no map yet, it has the whole window, title bar too: the mark and its words sit in the very middle.
            .padding(.horizontal, isOpen ? 36 : 0).padding(.top, isOpen ? 44 : 0)
            .padding(.bottom, isOpen ? Brand.Spacing.xl : 0)
            .ignoresSafeArea(edges: isOpen ? [] : .all)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Brand.bg).foregroundStyle(Brand.fg)
        .alert(
            model.asking?.confirm.title ?? "",
            isPresented: Binding(get: { model.asking != nil }, set: { if !$0 { model.dropQuestion() } }),
            presenting: model.asking
        ) { asked in
            Button(asked.confirm.button) { model.confirm(asked) }
            Button("Cancel", role: .cancel) { model.dropQuestion() }
        } message: {
            Text($0.confirm.words)
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: Brand.Spacing.l) {
            VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                Text(model.showsSettings ? "Settings" : model.showsActivity ? "Activity" : state.headline)
                    .font(Brand.sans(30, Brand.Weight.semibold)).tracking(-0.6)
                Text(
                    model.showsSettings
                        ? "Changes apply across Life." : model.showsActivity ? "Newest first." : state.detail
                )
                .font(Brand.sans(Brand.TextSize.body)).foregroundStyle(Brand.muted)
                .contentTransition(.numericText())
            }
            Spacer()
            if model.mode == .overview, model.selected != state.needsHim, let node = state.node(state.needsHim),
                let action = node.action
            {
                Button(action.words) { press(action, on: node) }
                    .buttonStyle(CreamButton()).disabled(model.busy[node.id] != nil)
            }
            if model.mode != .overview {
                Button {
                    withAnimation(.smooth(duration: 0.3)) {
                        model.mode = .overview
                    }
                } label: {
                    Text("Back")
                        .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                        .padding(.horizontal, Brand.Spacing.xl).frame(height: Brand.Size.tapTarget)
                        .floatingGlass(in: Capsule())
                }
                .buttonStyle(.plain)
            } else {
                HStack(spacing: Brand.Spacing.s) {
                    Button {
                        withAnimation(.smooth(duration: 0.3)) {
                            model.mode = .activity
                        }
                    } label: {
                        Text("Activity")
                            .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                            .padding(.horizontal, Brand.Spacing.xl).frame(height: Brand.Size.tapTarget)
                            .floatingGlass(in: Capsule())
                    }
                    .buttonStyle(.plain)

                    Button {
                        withAnimation(.smooth(duration: 0.3)) {
                            model.mode = .settings
                        }
                    } label: {
                        SettingsGearIcon(size: 18)
                            .frame(width: Brand.Size.tapTarget, height: Brand.Size.tapTarget)
                            .floatingGlass(in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Settings")
                    .help("Settings")
                }
            }
        }
    }

    private var map: some View {
        ZStack {
            OverviewMap(
                state: state, arrivals: model.arrivals, selected: $model.selected, notice: model.notice, press: openMap
            )
            .contentShape(Rectangle())
            if let node {
                let isOverLife = state.opensOverLife(node.id)
                HStack(spacing: 0) {
                    if isOverLife { Spacer(minLength: 0) }
                    Group {
                        if let source = model.importing {
                            OverviewImport(
                                name: node.name, state: model.importState(source),
                                choose: { model.chooseExport(for: source) },
                                drop: { model.drop($0, for: source) },
                                start: { model.startImport(for: source) }, close: close)
                        } else if let screen = model.screen,
                            let control = node.controls.first(where: { $0.id == OverviewScreenToday.control })
                        {
                            OverviewScreenToday(
                                store: screen, control: control, chosen: model.chosen[node.id],
                                problem: model.problem(on: node), act: { press($0, on: node) },
                                choose: { model.choose($0, on: node) },
                                back: { withAnimation(Brand.Motion.fast) { model.closeScreen() } }, close: close)
                        } else {
                            OverviewDetail(
                                node: node, busy: model.busy[node.id], chosen: model.chosen[node.id],
                                problem: model.problem(on: node), note: model.note(on: node),
                                act: { press($0, on: node) }, choose: { model.choose($0, on: node) },
                                openScreen: { withAnimation(Brand.Motion.fast) { model.openScreen() } },
                                close: close)
                        }
                    }
                    .frame(width: 352)
                    .accessibilityElement(children: .contain).accessibilityIdentifier("panel.\(node.id)")
                    if !isOverLife { Spacer(minLength: 0) }
                }
                .padding(.vertical, Brand.Spacing.s)
                .transition(
                    still ? .opacity : .move(edge: isOverLife ? .trailing : .leading).combined(with: .opacity))
            }
        }
    }

    private var slide: Animation { still ? Brand.Motion.fast : .smooth(duration: 0.42) }

    private func press(_ action: OverviewState.Press, on node: OverviewState.Node) {
        withAnimation(slide) { model.press(action.does, on: node) }
    }

    /// The map draws itself out of this Mac (`OverviewMap`); the rest of the window comes with it.
    private func openMap() {
        withAnimation(slide) { model.pressNotice() }
    }

    private func close() { withAnimation(slide) { model.closePanel() } }
}
