package com.otpinbox.forwarder

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import org.json.JSONObject

/**
 * Forwards every incoming SMS on a paired company phone straight from Android, so codes arrive in full even on
 * Android 15, which hides them in notifications. Long SMS arrive in parts, which are joined back together.
 * The notification route keeps running too; the server drops the duplicate.
 */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION || !Prefs.isPaired(context)) return
        val parts = Telephony.Sms.Intents.getMessagesFromIntent(intent)
        if (parts.isNullOrEmpty()) return

        val from = parts[0].displayOriginatingAddress ?: parts[0].originatingAddress ?: ""
        val text = parts.joinToString("") { it.displayMessageBody ?: it.messageBody ?: "" }
        if (text.isBlank()) return

        Prefs.markForwarded(context, "sms")
        Prefs.markForwarded(context, Status.SMS_DIRECT)
        val msg = JSONObject()
            .put("source", "sms")
            .put("from", from)
            .put("text", text)
            .put("sim", simSlot(intent))

        // Keep the receiver alive while we send (Android allows ~10 seconds).
        val pending = goAsync()
        Outbox.enqueueAndSend(context, msg) { pending.finish() }
    }

    /** Phone makers report the SIM slot under different extra names; returns "1", "2" or "". */
    @Suppress("DEPRECATION")
    private fun simSlot(intent: Intent): String {
        val extras = intent.extras ?: return ""
        for (key in listOf("android.telephony.extra.SLOT_INDEX", "slot", "simSlot", "slot_id", "simId", "phone")) {
            if (!extras.containsKey(key)) continue
            val value = extras.get(key)
            val n = (value as? Number)?.toInt() ?: value?.toString()?.toIntOrNull()
            if (n != null && n >= 0) return (n + 1).toString()
        }
        return ""
    }
}
