package com.raven.browser

import android.app.Activity
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.GridLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListPopupWindow
import android.widget.PopupMenu
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.isVisible
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewFeature
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.progressindicator.LinearProgressIndicator
import com.google.android.material.snackbar.Snackbar
import org.json.JSONArray

class MainActivity : AppCompatActivity(), TabHost {
    override val activity: Activity get() = this

    private val tabs = mutableListOf<BrowserTab>()
    private var current: BrowserTab? = null

    private lateinit var root: View
    private lateinit var address: EditText
    private lateinit var addressBox: LinearLayout
    private lateinit var securityIcon: ImageView
    private lateinit var clearAddress: ImageButton
    private lateinit var progress: LinearProgressIndicator
    private lateinit var webContainer: FrameLayout
    private lateinit var swipe: SwipeRefreshLayout
    private lateinit var home: View
    private lateinit var tabCount: TextView
    private lateinit var proxyChip: TextView
    private lateinit var adblockIcon: ImageView
    private lateinit var adblockCount: TextView
    private lateinit var findBar: View
    private lateinit var findInput: EditText
    private lateinit var findCount: TextView
    private lateinit var fullscreen: FrameLayout
    private lateinit var suggestPopup: ListPopupWindow
    private var suggestions: List<Entry> = emptyList()
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val proxyListener: () -> Unit = { onProxyChanged() }

    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res.resultCode, res.data))
        fileCallback = null
    }
    private val openList = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        res.data?.getStringExtra("url")?.let { navigate(it) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        bindViews()
        ProxyManager.addListener(proxyListener)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = onBack()
        })
        restoreSession()
        if (!handleIntent(intent) && tabs.isEmpty()) newTab(Prefs.homepage.ifEmpty { null }, false)
        onProxyChanged()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    override fun onPause() {
        super.onPause()
        saveSession()
        AdBlocker.persist()
    }

    override fun onDestroy() {
        ProxyManager.removeListener(proxyListener)
        tabs.forEach { it.destroy() }
        super.onDestroy()
    }

    // ------------------------------------------------------------------ Vues
    private fun bindViews() {
        root = findViewById(R.id.root)
        address = findViewById(R.id.address)
        addressBox = findViewById(R.id.addressBox)
        securityIcon = findViewById(R.id.securityIcon)
        clearAddress = findViewById(R.id.clearAddress)
        progress = findViewById(R.id.progress)
        webContainer = findViewById(R.id.webContainer)
        swipe = findViewById(R.id.swipe)
        home = findViewById(R.id.home)
        tabCount = findViewById(R.id.tabCount)
        proxyChip = findViewById(R.id.proxyChip)
        adblockIcon = findViewById(R.id.adblockIcon)
        adblockCount = findViewById(R.id.adblockCount)
        findBar = findViewById(R.id.findBar)
        findInput = findViewById(R.id.findInput)
        findCount = findViewById(R.id.findCount)
        fullscreen = findViewById(R.id.fullscreen)

        address.setOnEditorActionListener { _, action, event ->
            if (action == EditorInfo.IME_ACTION_GO || event?.keyCode == KeyEvent.KEYCODE_ENTER) {
                navigate(address.text.toString())
                true
            } else false
        }
        address.setOnFocusChangeListener { _, focused ->
            clearAddress.isVisible = focused
            if (focused) {
                val t = current
                address.setText(if (t == null || t.isHome) "" else t.url)
                address.selectAll()
            } else {
                suggestPopup.dismiss()
                current?.let { updateAddress(it) }
            }
        }
        address.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                if (!address.hasFocus()) return
                val text = s.toString()
                io.execute {
                    val list = Db.suggest(text)
                    runOnUiThread { showSuggestions(list) }
                }
            }
        })
        clearAddress.setOnClickListener { address.setText("") }

        suggestPopup = ListPopupWindow(this).apply {
            anchorView = addressBox
            isModal = false
            inputMethodMode = ListPopupWindow.INPUT_METHOD_NEEDED
            setOnItemClickListener { _, _, pos, _ -> suggestions.getOrNull(pos)?.let { navigate(it.url) } }
        }

        findViewById<View>(R.id.btnBack).setOnClickListener { current?.webView?.let { if (it.canGoBack()) it.goBack() } }
        findViewById<View>(R.id.btnForward).setOnClickListener { current?.webView?.let { if (it.canGoForward()) it.goForward() } }
        findViewById<View>(R.id.btnHome).setOnClickListener {
            val hp = Prefs.homepage
            if (hp.isNotEmpty()) navigate(hp) else current?.goHome()
        }
        findViewById<View>(R.id.btnTabs).setOnClickListener { showTabs() }
        findViewById<View>(R.id.btnMenu).setOnClickListener { showMenu(it) }
        findViewById<View>(R.id.adblockButton).setOnClickListener { showAdblock() }
        proxyChip.setOnClickListener { showProxyPanel() }
        home.findViewById<View>(R.id.homeSearch).setOnClickListener { address.requestFocus(); showKeyboard() }
        swipe.setOnRefreshListener { current?.webView?.reload(); swipe.isRefreshing = false }
        swipe.setColorSchemeColors(ContextCompat.getColor(this, R.color.accent))

        findInput.setOnEditorActionListener { _, _, _ -> current?.webView?.findNext(true); true }
        findInput.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                current?.webView?.findAllAsync(s.toString())
            }
        })
        findViewById<View>(R.id.findUp).setOnClickListener { current?.webView?.findNext(false) }
        findViewById<View>(R.id.findDown).setOnClickListener { current?.webView?.findNext(true) }
        findViewById<View>(R.id.findClose).setOnClickListener { closeFind() }
    }

    private fun showKeyboard() {
        (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).showSoftInput(address, InputMethodManager.SHOW_IMPLICIT)
    }

    private fun hideKeyboard() {
        (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(address.windowToken, 0)
    }

    private fun showSuggestions(list: List<Entry>) {
        suggestions = list
        if (list.isEmpty() || !address.hasFocus()) return suggestPopup.dismiss()
        suggestPopup.setAdapter(object : ArrayAdapter<Entry>(this, R.layout.item_row, list) {
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                val v = convertView ?: layoutInflater.inflate(R.layout.item_row, parent, false)
                val e = list[position]
                v.findViewById<TextView>(R.id.title).text = e.title.ifEmpty { e.url }
                v.findViewById<TextView>(R.id.subtitle).text = e.url
                v.findViewById<ImageView>(R.id.icon).setImageResource(R.drawable.ic_history)
                return v
            }
        })
        suggestPopup.width = addressBox.width
        if (!suggestPopup.isShowing) suggestPopup.show()
    }

    // ------------------------------------------------------------------ Onglets
    private fun newTab(url: String?, isPrivate: Boolean, background: Boolean = false): BrowserTab {
        val tab = BrowserTab(this, isPrivate)
        tabs.add(tab)
        if (url != null) tab.load(inputToUrl(url))
        if (!background || current == null) switchTo(tab) else updateUi()
        if (isPrivate && !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            Toast.makeText(this, R.string.private_shared_cookies, Toast.LENGTH_LONG).show()
        }
        return tab
    }

    override fun createTab(url: String?, isPrivate: Boolean, background: Boolean) = newTab(url, isPrivate, background)

    private fun switchTo(tab: BrowserTab) {
        current?.let { webContainer.removeView(it.webView) }
        current = tab
        (tab.webView.parent as? ViewGroup)?.removeView(tab.webView)
        webContainer.addView(tab.webView, FrameLayout.LayoutParams(-1, -1))
        closeFind()
        updateUi()
    }

    private fun closeTab(tab: BrowserTab) {
        val idx = tabs.indexOf(tab)
        if (idx < 0) return
        tabs.removeAt(idx)
        if (tab == current) {
            current = null
            webContainer.removeView(tab.webView)
            val next = tabs.getOrNull(idx) ?: tabs.getOrNull(idx - 1)
            if (next != null) switchTo(next) else newTab(null, false)
        }
        tab.destroy()
        if (tab.isPrivate && tabs.none { it.isPrivate }) wipePrivate()
        updateUi()
    }

    /** Efface toutes les données de navigation privée (dernier onglet privé fermé). */
    private fun wipePrivate() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            root.post { runCatching { ProfileStore.getInstance().deleteProfile(PRIVATE_PROFILE) } }
        }
    }

    private fun navigate(input: String) {
        suggestPopup.dismiss()
        address.clearFocus()
        hideKeyboard()
        val tab = current ?: newTab(null, false)
        tab.load(inputToUrl(input))
    }

    private fun handleIntent(intent: Intent?): Boolean {
        val target = when (intent?.action) {
            Intent.ACTION_VIEW -> intent.dataString
            Intent.ACTION_WEB_SEARCH -> intent.getStringExtra("query")
            Intent.ACTION_SEND -> intent.getStringExtra(Intent.EXTRA_TEXT)
            else -> null
        } ?: return false
        newTab(target, false)
        return true
    }

    private fun saveSession() {
        val urls = tabs.filter { !it.isPrivate && !it.isHome && it.url.startsWith("http") }.map { it.url }
        Prefs.sp.edit { putString("session", JSONArray(urls).toString()) }
    }

    private fun restoreSession() {
        val arr = runCatching { JSONArray(Prefs.sp.getString("session", "[]")) }.getOrNull() ?: return
        for (i in 0 until arr.length()) newTab(arr.getString(i), false, background = i > 0)
    }

    // ------------------------------------------------------------------ État de l'interface
    override fun onTabUpdated(tab: BrowserTab) {
        runOnUiThread { if (tab == current) updateUi() else tabCount.text = tabs.size.toString() }
    }

    private fun updateAddress(tab: BrowserTab) {
        if (address.hasFocus()) return
        address.setText(if (tab.isHome) "" else tab.url.removePrefix("https://").removeSuffix("/"))
        val (icon, color) = when {
            tab.isHome -> R.drawable.ic_search to R.color.text_muted
            tab.url.startsWith("https://") -> R.drawable.ic_lock to R.color.text_muted
            else -> R.drawable.ic_warning to R.color.warn
        }
        securityIcon.setImageResource(icon)
        securityIcon.imageTintList = ColorStateList.valueOf(ContextCompat.getColor(this, color))
        securityIcon.contentDescription = if (!tab.isHome && !tab.url.startsWith("https://") && ProxyManager.active != null) getString(R.string.proxy_http_warning) else null
    }

    private fun updateUi() {
        val tab = current ?: return
        updateAddress(tab)
        progress.isVisible = tab.progress in 1..99 && !tab.isHome
        progress.setProgressCompat(tab.progress, true)
        val canBack = tab.webView.canGoBack() || !tab.isHome
        findViewById<View>(R.id.btnBack).apply { isEnabled = canBack; alpha = if (canBack) 1f else 0.35f }
        findViewById<View>(R.id.btnForward).apply { isEnabled = tab.webView.canGoForward(); alpha = if (tab.webView.canGoForward()) 1f else 0.35f }
        tabCount.text = tabs.size.toString()
        home.isVisible = tab.isHome
        swipe.isEnabled = !tab.isHome
        val siteOff = AdBlocker.isSiteDisabled(hostOf(tab.url))
        val on = Prefs.adblock && !siteOff
        adblockIcon.setImageResource(if (on) R.drawable.ic_shield else R.drawable.ic_shield_off)
        adblockCount.text = if (on && tab.blocked > 0 && !tab.isHome) tab.blocked.toString() else ""
        applyPrivateStyle(tab.isPrivate)
        if (tab.isHome) fillHome(tab)
    }

    private fun applyPrivateStyle(private: Boolean) {
        val bar = ContextCompat.getColor(this, if (private) R.color.private_bg else R.color.toolbar)
        val field = ContextCompat.getColor(this, if (private) R.color.private_field else R.color.field)
        val text = if (private) 0xFFF1EAFF.toInt() else ContextCompat.getColor(this, R.color.text)
        findViewById<View>(R.id.topBar).setBackgroundColor(bar)
        findViewById<View>(R.id.bottomBar).setBackgroundColor(bar)
        addressBox.backgroundTintList = ColorStateList.valueOf(field)
        address.setTextColor(text)
        window.statusBarColor = bar
        window.navigationBarColor = bar
        val light = !private && (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) != android.content.res.Configuration.UI_MODE_NIGHT_YES
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
        }
        listOf(R.id.btnBack, R.id.btnForward, R.id.btnHome, R.id.btnMenu).forEach {
            (findViewById<ImageButton>(it)).imageTintList = ColorStateList.valueOf(text)
        }
        tabCount.setTextColor(text)
        tabCount.background.setTint(text)
    }

    private fun fillHome(tab: BrowserTab) {
        home.findViewById<View>(R.id.homePrivateText).isVisible = tab.isPrivate
        home.findViewById<TextView>(R.id.homeTitle).setText(if (tab.isPrivate) R.string.private_title else R.string.app_name)
        home.findViewById<TextView>(R.id.homeStats).text = getString(R.string.blocked_total, AdBlocker.total.get().toInt())
        val grid = home.findViewById<GridLayout>(R.id.topSites)
        grid.removeAllViews()
        if (tab.isPrivate) return
        io.execute {
            val sites = Db.topSites()
            runOnUiThread {
                grid.removeAllViews()
                val size = resources.displayMetrics.widthPixels / 4 - 24
                for (s in sites) {
                    val tv = TextView(this).apply {
                        text = s.title.ifEmpty { hostOf(s.url) }.take(18)
                        gravity = Gravity.CENTER
                        maxLines = 2
                        textSize = 12f
                        setTextColor(ContextCompat.getColor(this@MainActivity, R.color.text))
                        setCompoundDrawablesWithIntrinsicBounds(0, R.drawable.ic_globe, 0, 0)
                        compoundDrawablePadding = 8
                        setPadding(8, 16, 8, 16)
                        setBackgroundResource(android.R.drawable.list_selector_background)
                        setOnClickListener { navigate(s.url) }
                    }
                    grid.addView(tv, GridLayout.LayoutParams().apply { width = size })
                }
            }
        }
    }

    private fun onProxyChanged() {
        val p = ProxyManager.active
        proxyChip.text = when {
            ProxyManager.busy -> "…"
            p != null -> p.country ?: p.type.uppercase()
            else -> "OFF"
        }
        proxyChip.setBackgroundResource(if (p != null) R.drawable.bg_chip_on else R.drawable.bg_chip_off)
        val color = if (p != null) 0xFFFFFFFF.toInt() else ContextCompat.getColor(this, R.color.text_muted)
        proxyChip.setTextColor(color)
        proxyChip.compoundDrawablesRelative[0]?.setTint(color)
        tabs.forEach { it.updateWebRtcGuard() }
        current?.let { updateAddress(it) }
    }

    // ------------------------------------------------------------------ Retour arrière
    private fun onBack() {
        val tab = current ?: return finish()
        when {
            fullscreen.isVisible -> hideCustomView()
            findBar.isVisible -> closeFind()
            address.hasFocus() -> address.clearFocus()
            tab.webView.canGoBack() && !tab.isHome -> tab.webView.goBack()
            !tab.isHome -> tab.goHome()
            tabs.size > 1 -> closeTab(tab)
            else -> moveTaskToBack(true)
        }
    }

    private fun closeFind() {
        if (!::findBar.isInitialized) return
        findBar.isVisible = false
        current?.webView?.clearMatches()
        findInput.setText("")
    }

    override fun onFindResult(current: Int, total: Int) {
        findCount.text = if (total == 0) getString(R.string.no_results) else "$current/$total"
    }

    // ------------------------------------------------------------------ Panneaux
    private fun showMenu(anchor: View) {
        val tab = current ?: return
        val menu = PopupMenu(this, anchor)
        val m = menu.menu
        m.add(0, 1, 0, R.string.new_tab)
        m.add(0, 2, 0, R.string.new_private_tab)
        if (!tab.isHome && tab.url.startsWith("http")) {
            m.add(0, 3, 0, if (Db.isBookmarked(tab.url)) R.string.remove_bookmark else R.string.add_bookmark)
            m.add(0, 4, 0, R.string.find_in_page)
            m.add(0, 5, 0, R.string.share)
        }
        m.add(0, 6, 0, R.string.desktop_site).apply { isCheckable = true; isChecked = tab.desktopMode }
        m.add(0, 7, 0, R.string.bookmarks)
        m.add(0, 8, 0, R.string.history)
        m.add(0, 9, 0, R.string.downloads)
        m.add(0, 10, 0, R.string.proxy_manage)
        m.add(0, 11, 0, R.string.settings)
        menu.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> newTab(null, false)
                2 -> newTab(null, true)
                3 -> {
                    val added = Db.toggleBookmark(tab.url, tab.title.ifEmpty { tab.url })
                    Snackbar.make(root, if (added) R.string.bookmark_added else R.string.remove_bookmark, Snackbar.LENGTH_SHORT).show()
                }
                4 -> {
                    findBar.isVisible = true
                    findInput.requestFocus()
                }
                5 -> startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, tab.url), null))
                6 -> tab.setDesktop(!tab.desktopMode)
                7 -> openList.launch(Intent(this, ListActivity::class.java).putExtra("mode", "bookmarks"))
                8 -> openList.launch(Intent(this, ListActivity::class.java).putExtra("mode", "history"))
                9 -> startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS))
                10 -> startActivity(Intent(this, ProxyActivity::class.java))
                11 -> startActivity(Intent(this, SettingsActivity::class.java))
            }
            true
        }
        menu.show()
    }

    private fun showTabs() {
        val dialog = BottomSheetDialog(this)
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, 16, 0, 16) }
        val list = RecyclerView(this).apply { layoutManager = LinearLayoutManager(this@MainActivity) }
        list.adapter = object : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            override fun getItemCount() = tabs.size
            override fun onCreateViewHolder(parent: ViewGroup, type: Int) =
                object : RecyclerView.ViewHolder(layoutInflater.inflate(R.layout.item_row, parent, false)) {}

            override fun onBindViewHolder(h: RecyclerView.ViewHolder, pos: Int) {
                val t = tabs[pos]
                val v = h.itemView
                v.findViewById<TextView>(R.id.title).text = if (t.isHome) getString(if (t.isPrivate) R.string.private_title else R.string.new_tab) else t.title.ifEmpty { t.url }
                v.findViewById<TextView>(R.id.subtitle).text = if (t.isHome) "" else t.url
                val icon = v.findViewById<ImageView>(R.id.icon)
                if (t.favicon != null && !t.isPrivate) {
                    icon.setImageBitmap(t.favicon); icon.imageTintList = null
                } else icon.setImageResource(if (t.isPrivate) R.drawable.ic_mask else R.drawable.ic_globe)
                v.isSelected = t == current
                v.setBackgroundColor(if (t == current) ContextCompat.getColor(this@MainActivity, R.color.accent_soft) else 0)
                v.findViewById<ImageButton>(R.id.action1).apply {
                    isVisible = true
                    setImageResource(R.drawable.ic_close)
                    contentDescription = getString(R.string.close)
                    setOnClickListener {
                        closeTab(t)
                        if (tabs.isEmpty()) dialog.dismiss() else notifyDataSetChanged()
                    }
                }
                v.setOnClickListener { switchTo(t); dialog.dismiss() }
            }
        }
        val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(24, 0, 24, 8) }
        fun button(text: Int, action: () -> Unit) = com.google.android.material.button.MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
            setText(text); setOnClickListener { action(); dialog.dismiss() }
        }
        actions.addView(button(R.string.new_tab) { newTab(null, false) })
        actions.addView(button(R.string.new_private_tab) { newTab(null, true) }, LinearLayout.LayoutParams(-2, -2).apply { marginStart = 16 })
        actions.addView(button(R.string.close_all_tabs) {
            tabs.toList().forEach { closeTab(it) }
        }, LinearLayout.LayoutParams(-2, -2).apply { marginStart = 16 })
        box.addView(actions)
        box.addView(list)
        dialog.setContentView(box)
        dialog.show()
    }

    private fun showProxyPanel() {
        val dialog = BottomSheetDialog(this)
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, 24, 0, 24) }
        fun render() {
            box.removeAllViews()
            if (!ProxyManager.supported) {
                box.addView(TextView(this).apply { setText(R.string.proxy_unsupported); setPadding(48, 16, 48, 16) })
                return
            }
            val sw = MaterialSwitch(this).apply {
                setText(if (ProxyManager.active != null) R.string.proxy_on else R.string.proxy_off)
                textSize = 18f
                isChecked = ProxyManager.active != null
                isEnabled = ProxyManager.servers.isNotEmpty() && !ProxyManager.busy
                setPadding(48, 0, 48, 0)
                setOnCheckedChangeListener { _, on ->
                    if (on) ProxyManager.enable { ok -> if (!ok) Toast.makeText(this@MainActivity, R.string.proxy_all_failed, Toast.LENGTH_LONG).show() }
                    else ProxyManager.disable()
                }
            }
            box.addView(sw)
            box.addView(TextView(this).apply {
                text = ProxyManager.active?.let { listOfNotNull(it.name, it.lastIp?.let { ip -> getString(R.string.proxy_visible_ip, ip) }).joinToString(" · ") }
                    ?: getString(R.string.proxy_only_raven)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.text_muted))
                setPadding(48, 4, 48, 16)
            })
            if (ProxyManager.servers.isEmpty()) {
                box.addView(TextView(this).apply { setText(R.string.proxy_none); setPadding(48, 16, 48, 16) })
            } else {
                val rows = listOf<ProxyServer?>(null) + ProxyManager.servers
                for (p in rows) {
                    val v = layoutInflater.inflate(R.layout.item_row, box, false)
                    v.findViewById<TextView>(R.id.title).text = p?.name ?: getString(R.string.proxy_auto)
                    v.findViewById<TextView>(R.id.subtitle).text = p?.let { "${it.type}://${it.host}:${it.port}" } ?: ""
                    v.findViewById<ImageView>(R.id.icon).setImageResource(if (p == null) R.drawable.ic_zap else R.drawable.ic_globe)
                    v.findViewById<TextView>(R.id.extra).apply {
                        text = when {
                            p == null -> ""
                            p.lastError != null -> "✕"
                            p.lastLatency != null -> "${p.country ?: ""} ${p.lastLatency} ms".trim()
                            else -> p.country ?: ""
                        }
                        setTextColor(ContextCompat.getColor(this@MainActivity, if (p?.lastError != null) R.color.danger else R.color.ok))
                    }
                    val selected = ProxyManager.active != null && ((p == null && ProxyManager.selected == "auto") || (p != null && ProxyManager.selected == p.id))
                    if (selected) v.setBackgroundColor(ContextCompat.getColor(this, R.color.accent_soft))
                    v.setOnClickListener { ProxyManager.enable(p?.id ?: "auto") }
                    box.addView(v)
                }
            }
            val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(40, 16, 40, 0) }
            actions.addView(com.google.android.material.button.MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
                setText(if (ProxyManager.busy) R.string.proxy_testing else R.string.proxy_test_all)
                isEnabled = ProxyManager.servers.isNotEmpty() && !ProxyManager.busy
                setOnClickListener { ProxyManager.testAll() }
            })
            actions.addView(com.google.android.material.button.MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
                setText(R.string.proxy_manage)
                setOnClickListener { dialog.dismiss(); startActivity(Intent(this@MainActivity, ProxyActivity::class.java)) }
            }, LinearLayout.LayoutParams(-2, -2).apply { marginStart = 16 })
            box.addView(actions)
        }
        val listener: () -> Unit = { render() }
        ProxyManager.addListener(listener)
        dialog.setOnDismissListener { ProxyManager.removeListener(listener) }
        render()
        dialog.setContentView(box)
        dialog.show()
    }

    private fun showAdblock() {
        val tab = current ?: return
        val host = hostOf(tab.url)
        val siteOff = AdBlocker.isSiteDisabled(host)
        val b = MaterialAlertDialogBuilder(this)
            .setTitle(R.string.adblock)
            .setMessage(getString(R.string.adblock_blocked_page, if (siteOff) 0 else tab.blocked) + "\n" + getString(R.string.adblock_blocked_total, AdBlocker.total.get().toInt()))
            .setPositiveButton(R.string.close, null)
        if (host.isNotEmpty() && Prefs.adblock) {
            b.setNeutralButton(if (siteOff) R.string.adblock_enable_site else R.string.adblock_disable_site) { _, _ ->
                AdBlocker.toggleSite(host)
                tab.webView.reload()
            }
        }
        b.show()
    }

    override fun showLinkMenu(tab: BrowserTab, link: String?, image: String?) {
        val items = mutableListOf<Pair<Int, () -> Unit>>()
        if (link != null) {
            items += R.string.open_in_new_tab to { newTab(link, tab.isPrivate, background = true); Unit }
            items += R.string.open_in_private_tab to { newTab(link, true); Unit }
            items += R.string.copy_link to {
                (getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("url", link))
                Toast.makeText(this, R.string.link_copied, Toast.LENGTH_SHORT).show()
            }
            items += R.string.download_link to { onDownload(tab, link, tab.webView.settings.userAgentString, null, null) }
            items += R.string.share to { startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link), null)) }
        }
        if (image != null) {
            items += R.string.open_image to { newTab(image, tab.isPrivate, background = true); Unit }
            items += R.string.download_image to { onDownload(tab, image, tab.webView.settings.userAgentString, null, null) }
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(link ?: image)
            .setItems(items.map { getString(it.first) }.toTypedArray()) { _, i -> items[i].second() }
            .show()
    }

    // ------------------------------------------------------------------ Rappels des onglets
    override fun onPopupBlocked(tab: BrowserTab, url: String) {
        runOnUiThread {
            Snackbar.make(root, R.string.popup_blocked, Snackbar.LENGTH_LONG)
                .setAction(R.string.popup_open) { newTab(url, tab.isPrivate) }.show()
        }
    }

    override fun onProxyError(tab: BrowserTab) {
        Snackbar.make(root, R.string.proxy_failed, Snackbar.LENGTH_INDEFINITE)
            .setAction(R.string.proxy_try_another) { ProxyManager.failover { tab.webView.reload() } }.show()
    }

    override fun onDownload(tab: BrowserTab, url: String, userAgent: String, disposition: String?, mime: String?) {
        Snackbar.make(root, R.string.download_started, Snackbar.LENGTH_SHORT).show()
        Downloader.start(this, url, userAgent, disposition, mime, { name, uri ->
            val bar = Snackbar.make(root, getString(R.string.download_done, name), Snackbar.LENGTH_LONG)
            if (uri != null) bar.setAction(R.string.download_open) {
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)) }
            }
            bar.show()
        }, { Snackbar.make(root, R.string.download_failed, Snackbar.LENGTH_LONG).show() })
    }

    override fun askPermission(tab: BrowserTab, origin: String, what: String, result: (Boolean) -> Unit) {
        runOnUiThread {
            MaterialAlertDialogBuilder(this)
                .setMessage(getString(R.string.perm_ask, origin, what))
                .setPositiveButton(R.string.allow) { _, _ -> result(true) }
                .setNegativeButton(R.string.deny) { _, _ -> result(false) }
                .setOnCancelListener { result(false) }
                .show()
        }
    }

    override fun askHttpAuth(host: String, realm: String, result: (String, String) -> Unit, cancel: () -> Unit) {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(56, 8, 56, 0) }
        val user = EditText(this).apply { setHint(R.string.username) }
        val pass = EditText(this).apply { setHint(R.string.password); inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD }
        box.addView(user); box.addView(pass)
        MaterialAlertDialogBuilder(this)
            .setTitle(getString(R.string.sign_in) + " — " + host)
            .setMessage(realm)
            .setView(box)
            .setPositiveButton(R.string.sign_in) { _, _ -> result(user.text.toString(), pass.text.toString()) }
            .setNegativeButton(R.string.cancel) { _, _ -> cancel() }
            .setOnCancelListener { cancel() }
            .show()
    }

    override fun showCustomView(view: View, callback: WebChromeClient.CustomViewCallback) {
        customViewCallback = callback
        fullscreen.addView(view, FrameLayout.LayoutParams(-1, -1))
        fullscreen.isVisible = true
        WindowCompat.getInsetsController(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    override fun hideCustomView() {
        fullscreen.removeAllViews()
        fullscreen.isVisible = false
        WindowCompat.getInsetsController(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
    }

    override fun pickFiles(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
        fileCallback?.onReceiveValue(null)
        fileCallback = callback
        return try {
            pickFiles.launch(params.createIntent())
            true
        } catch (_: Exception) {
            fileCallback = null
            false
        }
    }
}
