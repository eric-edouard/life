#if DEBUG
    import LifeUI
    import SwiftUI

    struct CatalogGallery: View {
        let groups: [CatalogView.SectionSamples]
        var close: (() -> Void)?
        @State private var search = ""
        @State private var path: [String] = []

        private var filtered: [CatalogView.SectionSamples] {
            let query = search.filter { $0.isLetter || $0.isNumber }
            return groups.compactMap { group in
                let matches = group.components.filter { component in
                    query.isEmpty
                        || [group.name, component.id, component.model?.kind ?? ""]
                            .contains { value in
                                value.filter { $0.isLetter || $0.isNumber }.localizedCaseInsensitiveContains(query)
                            }
                }.sorted { $0.id < $1.id }
                return matches.isEmpty ? nil : (group.name, matches)
            }
        }

        var body: some View {
            let sections = filtered
            let pages = sections.flatMap(\.components)
            PageRouter(path: $path) {
                List {
                    ForEach(sections, id: \.name) { group in
                        Section(group.name) {
                            ForEach(group.components) { component in
                                NavigationLink(value: component.id) {
                                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                        Text(component.id).font(.body15)
                                        if let model = component.model {
                                            Text(verbatim: model.kind).font(.meta).foregroundStyle(Palette.muted)
                                        }
                                    }
                                }
                                .listRowBackground(Palette.card)
                            }
                        }
                    }
                }
                .scrollContentBackground(.hidden)
                .background(Palette.bg)
                .navigationTitle("Component gallery")
                .navigationBarTitleDisplayMode(.inline)
                .searchable(
                    text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Find a component"
                )
                .toolbar {
                    if let close {
                        CloseItem(close: close)
                    }
                }
                .navigationDestination(for: String.self) { name in
                    if let index = pages.firstIndex(where: { $0.id == name }) {
                        detail(pages[index])
                            .toolbar {
                                ToolbarItemGroup(placement: .bottomBar) {
                                    Button("Previous") { path = [pages[index - 1].id] }.disabled(index == 0)
                                    Spacer()
                                    Button("Next") { path = [pages[index + 1].id] }.disabled(index + 1 == pages.count)
                                }
                            }
                    }
                }
            }
            .preferredColorScheme(CatalogView.scheme)
            .tint(Palette.fg)
        }

        private func detail(_ component: CatalogView.Sample) -> some View {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                    component.render()
                    if let metadata = component.model {
                        field("Model code name", metadata.kind)
                        field("Description", metadata.guide)
                        field("Parameters", metadata.parameterList)
                        DisclosureGroup("Full parameter schema") {
                            Text(verbatim: metadata.parameters).font(.body15).textSelection(.enabled)
                        }
                        field("Example", metadata.example)
                        field("Available since catalog", String(metadata.since))
                        field("Raw model text", metadata.raw)
                    } else {
                        Text("The model cannot choose this component.").font(.line).foregroundStyle(Palette.muted)
                    }
                }
                .padding(Metrics.Spacing.l)
                .frame(maxWidth: Metrics.phoneWidth, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .background(Palette.bg)
            .navigationTitle(component.id)
            .navigationBarTitleDisplayMode(.inline)

        }

        private func field(_ label: String, _ value: String) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(label).font(.heading).foregroundStyle(Palette.muted)
                Text(verbatim: value).font(.body15).textSelection(.enabled)
            }
        }
    }
#endif
