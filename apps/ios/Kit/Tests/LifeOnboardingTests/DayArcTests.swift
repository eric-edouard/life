import CoreGraphics
import LifeOnboarding
import Testing

struct DayArcTests {
    @Test("day-arc") func theSunStandsOnTheArcAndAFingerFindsTheMomentUnderIt() {
        let size = DayArc.box
        #expect(DayArc.point(at: 0, in: size) == CGPoint(x: 8, y: 72))
        #expect(DayArc.point(at: 2, in: size) == CGPoint(x: 345, y: 72))
        #expect(DayArc.point(at: 0.5, in: size).y < 10)
        for index in 0..<12 {
            let x = DayArc.point(at: DayArc.part(index, of: 12), in: size).x
            #expect(DayArc.index(at: x, width: size.width, of: 12) == index)
        }
        #expect(DayArc.index(at: 0, width: size.width, of: 0) == 0)
    }
}
