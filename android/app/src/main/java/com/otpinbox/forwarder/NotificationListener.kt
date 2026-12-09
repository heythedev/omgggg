package com.otpinbox.forwarder

import android.app.Notification
import android.os.Bundle
import android.provider.Telephony
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject

/**
 * Reads new SMS and WhatsApp messages from their notifications. This needs only "notification access",
 * no SMS permission, so it works on phones that block SMS for third-party apps (Xiaomi, Redmi, POCO) and
 * doesn't trip Play Protect's "reads your SMS" warning.
 *
 * Every SMS is forwarded (company phones). WhatsApp: by default only messages that look like a code, so
 * personal chats on the phone stay private.
 */
class NotificationListener : NotificationListenerService() {
    private val recent = ArrayDeque<String>()

    override fun onListenerConnected() {
        SyncJob.schedulePeriodic(this)
    }

    private fun sourceOf(pkg: String): String? = when {
        pkg == "com.whatsapp" -> "whatsapp"
        pkg == "com.whatsapp.w4b" -> "whatsapp_business"
        pkg == Telephony.Sms.getDefaultSmsPackage(this) || pkg in SMS_APPS -> "sms"
        else -> null
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val source = sourceOf(sbn.packageName) ?: return
        if (!Prefs.isPaired(this)) return
        val n = sbn.notification
        if (n.flags and (Notification.FLAG_GROUP_SUMMARY or Notification.FLAG_ONGOING_EVENT) != 0) return

        val extras = n.extras
        var from = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        var text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString() ?: ""

        // Chat-style notifications carry the individual messages; the newest one is last.
        @Suppress("DEPRECATION")
        val messages = extras.getParcelableArray(Notification.EXTRA_MESSAGES)
        val last = messages?.lastOrNull() as? Bundle
        if (last != null) {
            last.getCharSequence("text")?.toString()?.let { text = it }
            last.getCharSequence("sender")?.toString()?.takeIf { it.isNotBlank() }?.let { sender ->
                if (!from.contains(sender)) from = if (from.isBlank()) sender else "$from: $sender"
            }
        }

        text = text.trim()
        if (text.isEmpty() || SUMMARY.matches(text)) return
        // Android 15 hid this code; the company build already sent the full SMS a moment ago.
        if (source == "sms" && text.equals(HIDDEN, ignoreCase = true) &&
            System.currentTimeMillis() - Prefs.lastForwarded(this, Status.SMS_DIRECT) < 60_000) return
        // WhatsApp's own notices ("Checking for new messages", "WhatsApp Web is active", backups) aren't messages.
        if (source != "sms" && from.trim().lowercase() in setOf("whatsapp", "whatsapp business")) return
        if (source != "sms" && !Prefs.forwardAllWhatsApp(this) && !Otp.looksLikeOtp(text)) return

        // Apps re-post the same notification when it updates; send each message once.
        val key = "$source|$from|$text"
        if (key in recent) return
        recent.addLast(key)
        if (recent.size > 50) recent.removeFirst()

        Prefs.markForwarded(this, if (source == "sms") "sms" else "whatsapp")
        Outbox.enqueueAndSend(this, JSONObject()
            .put("source", source)
            .put("from", from)
            .put("text", text))
    }

    companion object {
        // Common SMS apps, in case the phone's default SMS app can't be detected.
        private val SMS_APPS = setOf(
            "com.google.android.apps.messaging", // Google Messages
            "com.android.mms",                   // Xiaomi / MIUI / HyperOS, many others
            "com.samsung.android.messaging",     // Samsung
            "com.android.messaging",             // AOSP
            "com.oneplus.mms", "com.coloros.mms", "com.oplus.mms", // OnePlus, Oppo, Realme
            "com.vivo.mms", "com.asus.message", "com.motorola.messaging",
        )
        private const val HIDDEN = "Sensitive notification content hidden"
        private val SUMMARY =Regex("^\\d+\\s+(new\\s+)?(messages?|conversations?|chats?).*$", RegexOption.IGNORE_CASE)
    }
}
