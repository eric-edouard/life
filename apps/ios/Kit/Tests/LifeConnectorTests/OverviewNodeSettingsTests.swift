import LifeNavigation
import LifeSettingsMeta
import Testing

@Test func overviewNodeSettingsMapsEverySpecNode() {
    for network in ["whatsapp", "imessage", "instagram", "line", "messenger", "linkedin", "telegram"] {
        #expect(OverviewNodeSettings.path(for: network) == .messagingNetwork(network))
    }
    for source in ["gmail", "mail", "github", "calls", "screen-time", "notes", "health", "chatgpt", "claude", "photos"]
    {
        #expect(OverviewNodeSettings.path(for: source) == .privacy(.sources))
    }
    #expect(OverviewNodeSettings.path(for: "voice") == .area(.pendant))
    #expect(OverviewNodeSettings.path(for: "screen") == .rememberedScreen)
    #expect(OverviewNodeSettings.path(for: "screen-words") == .rememberedScreen)
    #expect(OverviewNodeSettings.path(for: "agents") == .agents)
    #expect(OverviewNodeSettings.path(for: "computer") == .area(.computer))
    #expect(OverviewNodeSettings.path(for: "phone-app") == .area(.phone))
    #expect(OverviewNodeSettings.path(for: "memory") == nil)
    #expect(OverviewNodeSettings.path(for: "ai") == nil)
    #expect(OverviewNodeSettings.path(for: "backup") == nil)
}

@Test func overviewZoomKeepsMapAboveNarrowBreakpoint() {
    let at748 = OverviewNodeSettings.zoom(forWidth: 748)
    #expect(abs(at748 - (748.0 / 864.0)) < 0.0001)
    #expect(at748 >= OverviewNodeSettings.minZoom)
    #expect(OverviewNodeSettings.zoom(forWidth: 700) == 0.86)
    #expect(OverviewNodeSettings.zoom(forWidth: 864) == 1)
    #expect(OverviewNodeSettings.zoom(forWidth: 1200) == 1)
}
