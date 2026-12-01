import LifeConnector
import Testing

@Test func answerFollowsUntilItsFirstLineReachesTheTop() {
    for height in [20.0, 599, 600, 800] {
        #expect(ThreadScroll.answer(height: height, viewport: 600, paused: false) == (height < 600 ? .bottom : .top))
        #expect(ThreadScroll.answer(height: height, viewport: 600, paused: true) == nil)
    }
    #expect(ThreadScroll.answer(height: 0, viewport: 600, paused: false) == nil)
}
