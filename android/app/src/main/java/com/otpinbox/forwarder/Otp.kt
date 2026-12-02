package com.otpinbox.forwarder

/** Rough check used to decide which WhatsApp messages are codes (the server does the exact extraction). */
object Otp {
    private val keyword = Regex(
        "otp|code|pin\\b|verif|passcode|password|token|one[- ]?time|कोड|ओटीपी|код|رمز",
        RegexOption.IGNORE_CASE,
    )
    private val digits = Regex("(?<![\\dA-Za-z])(\\d{3}[- ]\\d{3}|\\d{4,8})(?!\\d)")

    fun looksLikeOtp(text: String) = keyword.containsMatchIn(text) && digits.containsMatchIn(text)
}
