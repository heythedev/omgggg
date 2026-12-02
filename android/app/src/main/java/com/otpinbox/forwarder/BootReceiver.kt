package com.otpinbox.forwarder

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Restarts the background sync after the phone reboots or the app is updated. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!Prefs.isPaired(context)) return
        SyncJob.schedulePeriodic(context)
        SyncJob.scheduleRetry(context)
    }
}
