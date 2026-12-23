package com.ericedouard.life.answers

/** A payee's code the phone draws, with what the bank app will show beside it. */
data class PayCode(
    val payload: String,
    val source: String,
    /** The message holding it, as `fetch` opens it. */
    val ref: String?,
    /** What the code asks, else the card's amount. */
    val amount: String?,
    /** The card's amount when the code asks another: his invoice's, to check before he pays. */
    val invoiceAmount: String?,
    /** The name the bank app should show. */
    val payee: String?,
) {
    /** The figure, and its currency when it has one: "4,500" and "THB". */
    val figure: Pair<String, String?>?
        get() = amount?.let { if (' ' in it) it.substringBeforeLast(" ") to it.substringAfterLast(" ") else it to null }
}

/** The bank app a transfer card opens, by its account's scheme: its Android package, else its Play Store page. */
enum class BankApp(val packageName: String) {
    KPLUS("com.kasikorn.retail.mbanking.wap"), REVOLUT("com.revolut.revolut");

    val storePage: String get() = "https://play.google.com/store/apps/details?id=$packageName"
}

private val RequestForOwner.payAccount: Need? get() = needs.firstOrNull { it.kind == Need.Kind.ACCOUNT }
private val RequestForOwner.payInvoice: Need? get() = needs.firstOrNull { it.kind == Need.Kind.AMOUNT && it.value != null }
private val RequestForOwner.payQR: Need?
    get() = needs.firstOrNull { it.kind == Need.Kind.QR && it.payload != null && it.source != null }

/** Null when the account names no scheme it knows, and on a plan, whose start leads. */
val RequestForOwner.bankApp: BankApp?
    get() = if (filled?.role == RequestForOwner.Option.Role.START) null else when (payAccount?.scheme) {
        Need.Scheme.TH_ACCOUNT, Need.Scheme.PROMPTPAY -> BankApp.KPLUS
        Need.Scheme.IBAN, Need.Scheme.SWIFT -> BankApp.REVOLUT
        else -> null
    }

/** The payee's code, when Life sent its text. The code's own amount is Life's reading of it (`asks`). */
val RequestForOwner.payCode: PayCode? get() {
    val qr = payQR ?: return null
    return PayCode(
        payload = qr.payload ?: return null, source = qr.source ?: return null, ref = qr.ref, amount = qr.asks ?: payInvoice?.line,
        invoiceAmount = payInvoice?.line.takeIf { qr.asksOther == true }, payee = payAccount?.holder,
    )
}

/** Every need's rows, less the one code, account and amount drawn around the code. */
val RequestForOwner.shownNeedRows: List<NeedRow> get() {
    val hero = if (payCode == null) emptyList() else listOfNotNull(payQR, payAccount, payInvoice)
    return needs.filter { need -> hero.none { it === need } }.flatMap(Need::rows)
}

/** The party a payment goes to, when an account names them as its holder: a guess is never shown as the payee. */
val RequestForOwner.namedPayee: Party?
    get() = likelyPeople.firstOrNull { party -> !party.isOwner && needs.any { it.holder.equals(party.name, ignoreCase = true) } }
