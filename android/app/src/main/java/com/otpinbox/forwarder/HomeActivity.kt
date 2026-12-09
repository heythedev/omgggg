package com.otpinbox.forwarder

import android.app.Activity
import android.content.Intent
import android.content.pm.ResolveInfo
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.GridView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Home screen for company phones. On Android 15+ the home screen app is the one app a normal install
 * can be that Android trusts with codes in notifications, so this lets OTP Inbox read them without
 * developer settings. Shows the forwarding status on top and the phone's apps below.
 */
class HomeActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var grid: GridView

    private class App(val info: ResolveInfo, val label: String) {
        var icon: Drawable? = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(32), dp(16), 0)
            setBackgroundColor(Color.parseColor("#F8FAFC"))
        }
        status = TextView(this).apply {
            textSize = 15f
            setTextColor(Color.parseColor("#0F172A"))
            setPadding(dp(16), dp(14), dp(16), dp(14))
            setOnClickListener { startActivity(Intent(this@HomeActivity, PhoneSetupActivity::class.java)) }
        }
        root.addView(status, LinearLayout.LayoutParams(-1, -2))
        grid = GridView(this).apply {
            numColumns = 4
            verticalSpacing = dp(18)
            setPadding(0, dp(20), 0, dp(20))
            clipToPadding = false
            setOnItemClickListener { _, _, pos, _ -> open(adapter.getItem(pos) as App) }
        }
        root.addView(grid, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
    }

    override fun onResume() {
        super.onResume()
        renderStatus()
        loadApps()
    }

    // Nothing sits behind the home screen.
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {}

    private fun renderStatus() {
        val ok = Prefs.isPaired(this) && Status.notificationAccess(this)
        status.text = when {
            !Prefs.isPaired(this) -> "OTP Inbox isn't set up on this phone yet.\nTap to pair it."
            !ok -> "⚠ OTP Inbox can't read messages.\nTap to fix."
            else -> {
                val last = Prefs.lastForwarded(this, "sms")
                val ago = if (last == 0L) "not yet" else android.text.format.DateUtils.getRelativeTimeSpanString(last).toString()
                "✓ OTP Inbox: forwarding as ${Prefs.phoneName(this)}\nLast SMS forwarded: $ago · tap for details"
            }
        }
        status.background = GradientDrawable().apply {
            cornerRadius = dp(12).toFloat()
            setColor(Color.parseColor(if (ok) "#DCFCE7" else "#FEF3C7"))
        }
    }

    private fun loadApps() {
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = packageManager.queryIntentActivities(launcher, 0)
            .map { App(it, it.loadLabel(packageManager).toString()) }
            .sortedBy { it.label.lowercase() }
        grid.adapter = object : BaseAdapter() {
            override fun getCount() = apps.size
            override fun getItem(i: Int) = apps[i]
            override fun getItemId(i: Int) = i.toLong()
            override fun getView(i: Int, convert: View?, parent: ViewGroup): View {
                val cell = (convert as? LinearLayout) ?: LinearLayout(this@HomeActivity).apply {
                    orientation = LinearLayout.VERTICAL
                    gravity = Gravity.CENTER_HORIZONTAL
                    addView(ImageView(context), LinearLayout.LayoutParams(dp(48), dp(48)))
                    addView(TextView(context).apply {
                        textSize = 12f
                        gravity = Gravity.CENTER
                        maxLines = 1
                        ellipsize = TextUtils.TruncateAt.END
                        setTextColor(Color.parseColor("#334155"))
                        setPadding(dp(2), dp(4), dp(2), 0)
                    }, LinearLayout.LayoutParams(-1, -2))
                }
                val app = apps[i]
                if (app.icon == null) app.icon = app.info.loadIcon(packageManager)
                (cell.getChildAt(0) as ImageView).setImageDrawable(app.icon)
                (cell.getChildAt(1) as TextView).text = app.label
                return cell
            }
        }
    }

    private fun open(app: App) {
        val a = app.info.activityInfo
        startActivity(Intent(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .setClassName(a.packageName, a.name)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED))
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
