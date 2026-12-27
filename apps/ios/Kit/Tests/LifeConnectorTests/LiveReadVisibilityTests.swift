import LifeNavigation
import Testing

@Test(arguments: [false, true])
func liveReadsFollowTheWindow(isMac: Bool) {
    let active = LiveReadVisibility(isActive: true, isInactive: false, isMac: isMac)
    let inactive = LiveReadVisibility(isActive: false, isInactive: true, isMac: isMac)
    let background = LiveReadVisibility(isActive: false, isInactive: false, isMac: isMac)
    #expect(active == .active)
    #expect(active.isOnScreen)
    #expect(inactive != .active)
    #expect(inactive.isOnScreen == isMac)
    #expect(background == .offScreen)
    #expect(!background.isOnScreen)
}
