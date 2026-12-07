package com.otpinbox.forwarder

import android.content.Context
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import org.json.JSONObject

/** What the admin sees about this phone: battery and whether the needed permissions are on. */
object Status {
    fun isXiaomi() = Build.MANUFACTURER.equals("Xiaomi", ignoreCase = true) ||
        Build.BRAND.lowercase() in setOf("xiaomi", "redmi", "poco")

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
            .put("sms", notificationAccess(c))
            .put("notifications", notificationAccess(c))
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("appVersion", version)
            .put("smsApp", android.provider.Telephony.Sms.getDefaultSmsPackage(c) ?: "")
    }
}
