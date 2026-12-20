package com.raven.browser

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.provider.MediaStore
import android.text.Html
import android.view.View
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.GeolocationPermissions
import android.webkit.HttpAuthHandler
import android.webkit.PermissionRequest
import android.webkit.SslErrorHandler
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ProfileStore
import androidx.webkit.ScriptHandler
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URL

const val PRIVATE_PROFILE = "raven-private"

/** Ce que l'activité principale fournit aux onglets. */
interface TabHost {
    val activity: Activity
    fun onTabUpdated(tab: BrowserTab)
    fun createTab(url: String?, isPrivate: Boolean, background: Boolean, opener: BrowserTab? = null): BrowserTab
    fun onPopupBlocked(tab: BrowserTab, url: String)
    fun onProxyError(tab: BrowserTab)
    fun onDownload(tab: BrowserTab, url: String, userAgent: String, disposition: String?, mime: String?)
    fun askPermission(tab: BrowserTab, origin: String, what: String, result: (Boolean) -> Unit)
    fun askHttpAuth(host: String, realm: String, result: (String, String) -> Unit, cancel: () -> Unit)
    fun showCustomView(view: View, callback: WebChromeClient.CustomViewCallback)
    fun hideCustomView()
    fun pickFiles(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean
    fun showLinkMenu(tab: BrowserTab, link: String?, image: String?)
    fun onFindResult(current: Int, total: Int)
}

private const val WEBRTC_GUARD = """(function(){try{var b=function(){throw new DOMException('Blocked by Raven proxy','NotAllowedError')};
['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel'].forEach(function(n){if(window[n])window[n]=b});}catch(e){}})();"""

@SuppressLint("SetJavaScriptEnabled")
class BrowserTab(private val host: TabHost, val isPrivate: Boolean) {
    val webView = WebView(host.activity)
    var title = ""
    var url = ""
    var favicon: Bitmap? = null
    var progress = 100
    var isHome = true
    var desktopMode = false
    /** Groupe d'onglets auquel appartient l'onglet. */
    var groupId: String? = null
    @Volatile var blocked = 0
    @Volatile private var pageHost = ""
    private var webRtcGuard: ScriptHandler? = null
    private var proxyAuthTries = 0
    private val main = Handler(Looper.getMainLooper())
    private val mobileUa: String

    init {
        if (isPrivate && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            ProfileStore.getInstance().getOrCreateProfile(PRIVATE_PROFILE)
            WebViewCompat.setProfile(webView, PRIVATE_PROFILE)
        }
        val s = webView.settings
        mobileUa = s.userAgentString
        s.javaScriptEnabled = Prefs.javascript
        s.domStorageEnabled = true
        s.setSupportZoom(true)
        s.builtInZoomControls = true
        s.displayZoomControls = false
        s.useWideViewPort = true
        s.loadWithOverviewMode = true
        s.setSupportMultipleWindows(true)
        s.javaScriptCanOpenWindowsAutomatically = true
        s.mediaPlaybackRequiresUserGesture = true
        s.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        if (isPrivate) s.cacheMode = WebSettings.LOAD_NO_CACHE
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(s, Prefs.forceDark)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, !Prefs.blockThirdPartyCookies)
        webView.webViewClient = Client()
        webView.webChromeClient = Chrome()
        webView.setDownloadListener(DownloadListener { url, ua, disposition, mime, _ -> host.onDownload(this, url, ua, disposition, mime) })
        webView.setFindListener { active, total, done -> if (done) host.onFindResult(if (total == 0) 0 else active + 1, total) }
        webView.setOnLongClickListener { onLongPress() }
        updateWebRtcGuard()
    }

    fun load(target: String) {
        isHome = false
        val headers = if (Prefs.doNotTrack) mapOf("DNT" to "1", "Sec-GPC" to "1") else emptyMap()
        webView.loadUrl(target, headers)
        host.onTabUpdated(this)
    }

    fun goHome() {
        isHome = true
        title = ""
        url = ""
        host.onTabUpdated(this)
    }

    fun setDesktop(on: Boolean) {
        desktopMode = on
        webView.settings.userAgentString =
            if (on) mobileUa.replace(Regex("\\(Linux;[^)]*\\)"), "(X11; Linux x86_64)").replace(" Mobile", "") else mobileUa
        webView.settings.loadWithOverviewMode = !on
        if (!isHome) webView.reload()
    }

    /** Bloque WebRTC quand le proxy est actif (sinon l'IP réelle peut fuiter par UDP). */
    fun updateWebRtcGuard() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        val want = ProxyManager.active != null
        if (want && webRtcGuard == null) webRtcGuard = WebViewCompat.addDocumentStartJavaScript(webView, WEBRTC_GUARD, setOf("*"))
        if (!want && webRtcGuard != null) {
            webRtcGuard?.remove()
            webRtcGuard = null
        }
    }

    fun destroy() {
        webView.stopLoading()
        (webView.parent as? android.view.ViewGroup)?.removeView(webView)
        webView.destroy()
    }

    private fun onLongPress(): Boolean {
        val r = webView.hitTestResult
        when (r.type) {
            WebView.HitTestResult.SRC_ANCHOR_TYPE -> host.showLinkMenu(this, r.extra, null)
            WebView.HitTestResult.IMAGE_TYPE -> host.showLinkMenu(this, null, r.extra)
            WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE -> {
                val image = r.extra
                val msg = Handler(Looper.getMainLooper()) { m ->
                    host.showLinkMenu(this, m.data.getString("url"), image)
                    true
                }.obtainMessage()
                webView.requestFocusNodeHref(msg)
            }
            else -> return false
        }
        return true
    }

    private fun errorPage(failingUrl: String, title: String, detail: String) {
        val u = Html.escapeHtml(failingUrl)
        val html = """<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>body{font-family:sans-serif;padding:15vh 24px;color:#1b1e2b;background:#fff}
            @media(prefers-color-scheme:dark){body{color:#e8e9ee;background:#121317}}
            h1{font-size:22px}p{color:#888;word-break:break-all}
            a{display:inline-block;margin-top:16px;padding:10px 18px;border-radius:8px;background:#6b4dff;color:#fff;text-decoration:none}</style>
            <h1>${Html.escapeHtml(title)}</h1><p>$u</p><p>${Html.escapeHtml(detail)}</p>
            <a href="$u">${Html.escapeHtml(host.activity.getString(R.string.retry))}</a>"""
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", failingUrl)
    }

    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (!Prefs.adblock || request.isForMainFrame) return null
            val h = request.url.host ?: return null
            if (!AdBlocker.isBlocked(h) || AdBlocker.isSiteDisabled(pageHost)) return null
            blocked++
            AdBlocker.countBlocked()
            main.post { host.onTabUpdated(this@BrowserTab) }
            return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            val scheme = uri.scheme?.lowercase()
            if (scheme == "http" || scheme == "https" || scheme == "about" || scheme == "data" || scheme == "blob") return false
            // Liens vers d'autres applications (mailto:, tel:, intent:, market:…).
            return try {
                val intent = if (scheme == "intent") Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME) else Intent(Intent.ACTION_VIEW, uri)
                intent.addCategory(Intent.CATEGORY_BROWSABLE)
                intent.component = null
                intent.selector = null
                host.activity.startActivity(intent)
                true
            } catch (_: Exception) {
                true
            }
        }

        override fun onPageStarted(view: WebView, url: String, icon: Bitmap?) {
            this@BrowserTab.url = url
            pageHost = hostOf(url)
            blocked = 0
            favicon = icon
            isHome = false
            proxyAuthTries = 0
            host.onTabUpdated(this@BrowserTab)
        }

        override fun onPageFinished(view: WebView, url: String) {
            this@BrowserTab.url = url
            host.onTabUpdated(this@BrowserTab)
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            this@BrowserTab.url = url
            if (!isPrivate && !isReload && url.startsWith("http")) io.execute { Db.addVisit(url, view.title ?: "") }
            host.onTabUpdated(this@BrowserTab)
        }

        override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, h: String, realm: String) {
            val creds = ProxyManager.credentialsFor(h)
            if (creds != null && proxyAuthTries++ < 3) return handler.proceed(creds.first, creds.second)
            host.askHttpAuth(h, realm, { u, p -> handler.proceed(u, p) }, { handler.cancel() })
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
            errorPage(error.url, host.activity.getString(R.string.ssl_error), "SSL error ${error.primaryError}")
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            val code = error.errorCode
            errorPage(request.url.toString(), host.activity.getString(R.string.error_title), error.description.toString())
            if (ProxyManager.active != null && (code == ERROR_PROXY_AUTHENTICATION || code == ERROR_CONNECT || code == ERROR_HOST_LOOKUP || code == ERROR_TIMEOUT)) {
                host.onProxyError(this@BrowserTab)
            }
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onProgressChanged(view: WebView, newProgress: Int) {
            progress = newProgress
            host.onTabUpdated(this@BrowserTab)
        }

        override fun onReceivedTitle(view: WebView, t: String?) {
            title = t.orEmpty()
            val u = view.url
            if (!isPrivate && u != null && u.startsWith("http")) io.execute { Db.updateTitle(u, title) }
            host.onTabUpdated(this@BrowserTab)
        }

        override fun onReceivedIcon(view: WebView, icon: Bitmap?) {
            favicon = icon
            host.onTabUpdated(this@BrowserTab)
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val transport = resultMsg.obj as WebView.WebViewTransport
            if (!isUserGesture && Prefs.blockPopups) {
                // On capture l'adresse de la pop-up sans l'afficher, pour proposer de l'ouvrir.
                val probe = WebView(host.activity)
                probe.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                        host.onPopupBlocked(this@BrowserTab, r.url.toString())
                        v.destroy()
                        return true
                    }
                }
                transport.webView = probe
                resultMsg.sendToTarget()
                return true
            }
            val tab = host.createTab(null, isPrivate, false, this@BrowserTab)
            transport.webView = tab.webView
            resultMsg.sendToTarget()
            tab.isHome = false
            return true
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            val wanted = request.resources.filter { it == PermissionRequest.RESOURCE_VIDEO_CAPTURE || it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }
            if (wanted.isEmpty()) return request.deny()
            val label = wanted.joinToString(", ") {
                host.activity.getString(if (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE) R.string.perm_camera else R.string.perm_mic)
            }
            host.askPermission(this@BrowserTab, request.origin.host ?: "", label) { ok ->
                if (ok) request.grant(wanted.toTypedArray()) else request.deny()
            }
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
            host.askPermission(this@BrowserTab, hostOf(origin), host.activity.getString(R.string.perm_location)) { ok -> callback.invoke(origin, ok, false) }
        }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) = host.showCustomView(view, callback)
        override fun onHideCustomView() = host.hideCustomView()

        override fun onShowFileChooser(webView: WebView, filePathCallback: ValueCallback<Array<Uri>>, fileChooserParams: FileChooserParams) =
            host.pickFiles(filePathCallback, fileChooserParams)
    }
}

/** Téléchargements : gestionnaire Android, ou téléchargement direct à travers le proxy actif. */
object Downloader {
    private val main = Handler(Looper.getMainLooper())

    fun start(ctx: Context, url: String, ua: String, disposition: String?, mime: String?, done: (String, Uri?) -> Unit, failed: () -> Unit) {
        val name = URLUtil.guessFileName(url, disposition, mime)
        val cookies = CookieManager.getInstance().getCookie(url)
        val proxy = ProxyManager.active
        if (proxy == null) {
            val req = android.app.DownloadManager.Request(Uri.parse(url))
                .addRequestHeader("User-Agent", ua)
                .setMimeType(mime)
                .setTitle(name)
                .setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            if (cookies != null) req.addRequestHeader("Cookie", cookies)
            if (Build.VERSION.SDK_INT >= 29) req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            else req.setDestinationInExternalFilesDir(ctx, Environment.DIRECTORY_DOWNLOADS, name)
            (ctx.getSystemService(Context.DOWNLOAD_SERVICE) as android.app.DownloadManager).enqueue(req)
            return
        }
        io.execute {
            try {
                val type = if (proxy.type.startsWith("socks")) Proxy.Type.SOCKS else Proxy.Type.HTTP
                val conn = URL(url).openConnection(Proxy(type, InetSocketAddress.createUnresolved(proxy.host, proxy.port))) as HttpURLConnection
                conn.setRequestProperty("User-Agent", ua)
                if (cookies != null) conn.setRequestProperty("Cookie", cookies)
                if (type == Proxy.Type.HTTP && proxy.hasAuth) {
                    val cred = b64("${proxy.username}:${proxy.password ?: ""}".toByteArray())
                    conn.setRequestProperty("Proxy-Authorization", "Basic $cred")
                }
                conn.connectTimeout = 15_000
                conn.readTimeout = 30_000
                if (conn.responseCode !in 200..299) throw Exception("HTTP ${conn.responseCode}")
                val uri: Uri?
                if (Build.VERSION.SDK_INT >= 29) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, name)
                        put(MediaStore.Downloads.MIME_TYPE, mime ?: conn.contentType ?: "application/octet-stream")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val resolver = ctx.contentResolver
                    uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw Exception("MediaStore")
                    resolver.openOutputStream(uri)!!.use { out -> conn.inputStream.use { it.copyTo(out) } }
                    resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
                } else {
                    val dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)!!
                    File(dir, name).outputStream().use { out -> conn.inputStream.use { it.copyTo(out) } }
                    uri = null
                }
                main.post { done(name, uri) }
            } catch (_: Exception) {
                main.post { failed() }
            }
        }
    }
}
