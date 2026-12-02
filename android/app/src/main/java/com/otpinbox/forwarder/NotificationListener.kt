package com.otpinbox.forwarder

import android.app.Notification
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject

/**
 * Reads WhatsApp / WhatsApp Business notifications. By default only messages that look like a
 * code are forwarded, so personal chats on the phone stay private.
 */
class NotificationListener : NotificationListenerService() {
    private val recent = ArrayDeque<String>()

    override fun onListenerConnected() {
        SyncJob.schedulePeriodic(this)
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val source = when (sbn.packageName) {
            "com.whatsapp" -> "whatsapp"
            "com.whatsapp.w4b" -> "whatsapp_business"
            else -> return
        }
        if (!Prefs.isPaired(this)) return
        val n = sbn.notification
        if (n.flags and (Notification.FLAG_GROUP_SUMMARY or Notification.FLAG_ONGOING_EVENT) != 0) return

        val extras = n.extras
        var from = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        var text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString() ?: ""

        // Chat notifications carry the individual messages; the newest one is last.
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
        if (text.isEmpty() || Regex("^\\d+ new messages?$", RegexOption.IGNORE_CASE).matches(text)) return
        if (!Prefs.forwardAllWhatsApp(this) && !Otp.looksLikeOtp(text)) return

        // WhatsApp re-posts the same notification when it updates; send each message once.
        val key = "$source|$from|$text"
        if (key in recent) return
        recent.addLast(key)
        if (recent.size > 30) recent.removeFirst()

        Outbox.enqueueAndSend(this, JSONObject()
            .put("source", source)
            .put("from", from)
            .put("text", text))
    }
}
