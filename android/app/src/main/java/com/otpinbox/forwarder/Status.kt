package com.otpinbox.forwarder

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import org.json.JSONObject

/** What the admin sees about this phone: battery and whether the needed permissions are on. */
object Status {
    fun smsAllowed(c: Context) =
        c.checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED

    fun notificationAccess(c: Context): Boolean {
        val enabled = Settings.Secure.getString(c.contentResolver, "enabled_notification_listeners") ?: return false
        return enabled.contains(c.packageName)
    }

    fun batteryUnrestricted(c: Context): Boolean {
        val pm = c.getSystemService(PowerManager::class.java)
        return pm.isIgnoringBatteryOptimizations(c.packageName)
    }

    fun collect(c: Context): JSONObject {
        val battery = c.getSystemService(BatteryManager::class.java)
            .getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val version = c.packageManager.getPackageInfo(c.packageName, 0).versionName ?: ""
        return JSONObject()
            .put("battery", battery)
            .put("sms", smsAllowed(c))
            .put("notifications", notificationAccess(c))
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("appVersion", version)
    }
}
