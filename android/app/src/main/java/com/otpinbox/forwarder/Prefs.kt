package com.otpinbox.forwarder

import android.content.Context

/** Pairing details and settings, kept in app-private storage. */
object Prefs {
    private fun sp(c: Context) = c.getSharedPreferences("otpinbox", Context.MODE_PRIVATE)

    /** Pre-filled on first start; can be changed. */
    const val DEFAULT_SERVER = "https://otp-inbox-b194.onrender.com"

    fun server(c: Context): String = sp(c).getString("server", "") ?: ""
    fun token(c: Context): String = sp(c).getString("token", "") ?: ""
    fun phoneName(c: Context): String = sp(c).getString("phoneName", "") ?: ""
    fun isPaired(c: Context) = token(c).isNotEmpty()
    fun setServer(c: Context, server: String) = sp(c).edit().putString("server", server).apply()

    /**
     * Whether this phone is used to read codes (signed-in inbox). Company phones that only forward
     * messages don't need anyone's login, so they open straight to their forwarding status.
     */
    fun wantsInbox(c: Context) = sp(c).getBoolean("wantsInbox", server(c).isNotEmpty() && !isPaired(c))
    fun setWantsInbox(c: Context, on: Boolean) = sp(c).edit().putBoolean("wantsInbox", on).apply()

    /** When this phone last forwarded a real SMS / WhatsApp message (shown on the status screen). */
    fun lastForwarded(c: Context, source: String) = sp(c).getLong("last_$source", 0L)
    fun markForwarded(c: Context, source: String) = sp(c).edit().putLong("last_$source", System.currentTimeMillis()).apply()

    /** Set when the server rejects our token, e.g. an admin re-paired or deleted this phone. */
    fun wasDisconnected(c: Context) = sp(c).getBoolean("disconnected", false)

    /** Off by default: only WhatsApp messages that look like a code are forwarded. */
    fun forwardAllWhatsApp(c: Context) = sp(c).getBoolean("waAll", false)
    fun setForwardAllWhatsApp(c: Context, on: Boolean) = sp(c).edit().putBoolean("waAll", on).apply()

    fun savePairing(c: Context, server: String, token: String, phoneName: String) {
        sp(c).edit()
            .putString("server", server)
            .putString("token", token)
            .putString("phoneName", phoneName)
            .putBoolean("disconnected", false)
            .apply()
    }

    fun markDisconnected(c: Context) {
        sp(c).edit().remove("token").putBoolean("disconnected", true).apply()
    }

    fun unpair(c: Context) {
        sp(c).edit().remove("token").remove("phoneName").putBoolean("disconnected", false).apply()
    }
}
