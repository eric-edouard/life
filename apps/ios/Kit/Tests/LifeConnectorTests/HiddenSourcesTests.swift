import LifeWire
import Testing

@Test func hiddenSourcesReadAndChange() {
    #expect(HiddenSources.of(nil) == [])
    #expect(HiddenSources.of(.list([.string("whatsapp"), .number(1)])) == ["whatsapp"])
    #expect(
        HiddenSources.after(["gmail"], "whatsapp", isHidden: false) == .list([.string("gmail"), .string("whatsapp")]))
    #expect(HiddenSources.after(["gmail", "whatsapp"], "gmail", isHidden: true) == .list([.string("whatsapp")]))
}
