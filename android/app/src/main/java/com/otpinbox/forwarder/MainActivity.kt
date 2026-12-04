package com.otpinbox.forwarder

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.view.Menu
import android.view.MenuItem
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebChromeClient
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * One app for everyone. Team members sign in here and read the codes (the OTP Inbox web app,
 * shown inside the app). On the company phones, "Company phone setup" in the menu also turns on
 * forwarding of that phone's SMS and WhatsApp codes.
 */
class MainActivity : Activity() {
    private var web: WebView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Prefs.server(this).isEmpty()) showServerForm() else showInbox()
    }

    override fun onResume() {
        super.onResume()
        // Keep the company-phone heartbeat going whenever the app is opened.
        if (Prefs.isPaired(this)) SyncJob.schedulePeriodic(this)
    }

    // ---------- first start: which server? ----------

    private fun showServerForm() {
        web = null
        val dp = resources.displayMetrics.density
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding((20 * dp).toInt(), (24 * dp).toInt(), (20 * dp).toInt(), (24 * dp).toInt())
        }
        root.addView(TextView(this).apply {
            text = "Welcome to OTP Inbox"
            textSize = 22f
            setTypeface(typeface, Typeface.BOLD)
        })
        root.addView(TextView(this).apply {
            text = "Enter your company's OTP Inbox address. Your admin can tell you what it is."
            textSize = 15f
            setPadding(0, (8 * dp).toInt(), 0, (8 * dp).toInt())
        })
        val input = EditText(this).apply {
            hint = "e.g. https://otp.yourcompany.com"
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
            setText(Prefs.server(this@MainActivity))
        }
        root.addView(input)
        val error = TextView(this).apply { setTextColor(Color.parseColor("#DC2626")) }
        root.addView(error)
        root.addView(Button(this).apply {
            text = "Continue"
            isAllCaps = false
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply { cornerRadius = 8 * dp; setColor(Color.parseColor("#2563EB")) }
            setOnClickListener {
                val s = input.text.toString().trim()
                if (s.isEmpty()) { error.text = "Enter the address first."; return@setOnClickListener }
                Prefs.setServer(this@MainActivity, Api.baseUrl(s))
                showInbox()
            }
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = (8 * dp).toInt() })
        setContentView(ScrollView(this).apply { addView(root) })
    }

    // ---------- the inbox ----------

    @SuppressLint("SetJavaScriptEnabled")
    private fun showInbox() {
        val server = Prefs.server(this)
        val host = Uri.parse(server).host
        CookieManager.getInstance().setAcceptCookie(true)
        val view = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            // Without a WebChromeClient, WebView silently answers every confirm()/prompt() with "cancel",
            // which would break "Copy anyway?", Delete, Re-pair and Reset password.
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                // Stay inside the app for OTP Inbox pages; open anything else in the browser.
                override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                    if (request.url.host == host && !request.url.path.orEmpty().endsWith(".apk")) return false
                    openInBrowser(request.url)
                    return true
                }

                override fun onReceivedError(v: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                    if (request.isForMainFrame) {
                        v.loadData(offlinePage(), "text/html", "utf-8")
                    }
                }
            }
            setDownloadListener { url, _, _, _, _ -> openInBrowser(Uri.parse(url)) }
        }
        web = view
        setContentView(view)
        view.loadUrl(server)
    }

    private fun offlinePage() = """
        <html><body style="font-family:sans-serif;padding:24px;text-align:center">
        <h3>Can't reach OTP Inbox</h3>
        <p>Check the internet connection, then use ⋮ → Reload.</p>
        <p style="color:#888">${Prefs.server(this)}</p></body></html>
    """.trimIndent()

    private fun openInBrowser(uri: Uri) {
        try { startActivity(Intent(Intent.ACTION_VIEW, uri)) } catch (e: Exception) {}
    }

    @Deprecated("Still the simplest way to handle Back for a WebView on all Android versions")
    override fun onBackPressed() {
        val w = web
        if (w != null && w.canGoBack()) w.goBack() else super.onBackPressed()
    }

    // ---------- menu ----------

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, 1, 0, "Reload")
        menu.add(0, 2, 0, if (Prefs.isPaired(this)) "Company phone: ${Prefs.phoneName(this)}" else "Company phone setup")
        menu.add(0, 3, 0, "Change server address")
        return true
    }

    override fun onPrepareOptionsMenu(menu: Menu): Boolean {
        menu.findItem(2)?.title = if (Prefs.isPaired(this)) "Company phone: ${Prefs.phoneName(this)}" else "Company phone setup"
        return super.onPrepareOptionsMenu(menu)
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        when (item.itemId) {
            1 -> showInbox()
            2 -> startActivity(Intent(this, PhoneSetupActivity::class.java))
            3 -> showServerForm()
            else -> return super.onOptionsItemSelected(item)
        }
        return true
    }
}
