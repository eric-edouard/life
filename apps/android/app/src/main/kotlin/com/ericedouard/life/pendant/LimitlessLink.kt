package com.ericedouard.life.pendant

/** The Limitless Pendant over Bluetooth. */
class LimitlessLink(private val link: GattLink) : LimitlessDevice {
    private val commands = LimitlessCommands()

    override val notifications get() = link.notifications

    suspend fun listen() = link.subscribe(LimitlessGatt.service, LimitlessGatt.data)

    override suspend fun send(command: LimitlessCommand) = link.write(LimitlessGatt.service, LimitlessGatt.control, commands.next(command))

    override suspend fun battery() = OmiBattery.of(link.read(OmiGatt.batteryService, OmiGatt.batteryLevel), null)?.percent
}
