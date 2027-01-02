import LifeNavigation
import LifeSettingsMeta
import LifeWire
import Testing

@Suite("TextDesign")
struct TextDesignTests {
    /// A basic Life serves that no control changes would be lost: name it in `TextDesign`.
    @Test func everyBasicHasItsControlOnce() {
        #expect(TextDesign.all.sorted() == DesignCatalog.basicDefinitions.map(\.name).sorted())
    }

    @Test func allTextGrowsTogetherInsideTheBounds() throws {
        let large = TextDesign.sizes(at: 200)
        #expect(large["answer.body.size"] == "34" && large["greeting.size"] == "96")
        let small = TextDesign.sizes(at: 60)
        #expect(small["thread.caption.size"] == "11" && small["answer.body.size"] == "11")
        #expect(TextDesign.sizes(at: 900) == large)
        #expect(large.count == TextDesign.styles.count)
    }

    @Test func theScaleIsWhatTheSizesSay() {
        #expect(TextDesign.scale(of: .builtIn) == 100)
        #expect(TextDesign.scale(of: DesignCatalog.builtIn.changing(TextDesign.sizes(at: 200))) == 200)
        #expect(TextDesign.scale(of: DesignCatalog.builtIn.changing(["answer.body.size": "34"])) == 111)
    }

    @Test func onlyWhatChangedGoesBackToStandard() {
        let mine = DesignCatalog.builtIn.changing(["answer.body.size": "20", "thread.turnGap": "40"])
        #expect(
            TextDesign.standards(TextDesign.names(of: "answer.body"), in: mine) == ["answer.body.size": "17"])
        #expect(TextDesign.standards(TextDesign.all, in: .builtIn).isEmpty)
    }

    @Test func aValueIsWholeAndInsideItsBounds() throws {
        let weight = try #require(TextDesign.definition("answer.body.weight"))
        #expect(TextDesign.written(449.6, for: weight) == "450" && TextDesign.written(5, for: weight) == "200")
    }

    @Test func ownColorsAreAPair() {
        #expect(BubbleColors("tint") == nil)
        #expect(BubbleColors("#ABCDEF/#123456") == BubbleColors(light: "#ABCDEF", dark: "#123456"))
        #expect(BubbleColors(BubbleColors.start.value) == .start)
    }
}
