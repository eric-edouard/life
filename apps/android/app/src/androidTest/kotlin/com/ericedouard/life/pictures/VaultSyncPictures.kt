package com.ericedouard.life.pictures

import com.ericedouard.life.messaging.CodeSaves
import com.ericedouard.life.signin.VaultItem
import com.ericedouard.life.signin.VaultItemsKey
import kotlinx.serialization.json.Json
import org.junit.Test

class VaultSyncPictures : Pictures() {
    @Test fun compare() {
        val text = VaultItemsKey.generate()
        val key = VaultItemsKey.parse(text)
        val items = listOf(
            key.seal(VaultItem.Login("example.test", "sample", "made-up")),
            key.seal(VaultItem.Card("4242424242424242", "Test", 4, 2039)),
        )
        val body = Json.encodeToString(CodeSaves(key.vault, items, emptyList()))
        at("vault-sync", "Vault sync", "Recovery with two computer copies awaiting consent.", "security",
            Look.Light, Look.LargeText, life = { MadeUpLife(plain = mapOf("/vault/items" to body)) }) {
            withScreenLock {
                scrollTo("Your Vault")
                tap("Your Vault")
                tap("Sync with your computer")
                tap("Unlock Vault")
                enterPin()
                see("Enter your Vault recovery key")
                write(text)
                scrollTo("Compare")
                tap("Compare")
                see("Sync new items")
            }
        }
    }
}
