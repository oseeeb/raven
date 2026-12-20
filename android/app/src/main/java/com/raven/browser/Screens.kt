package com.raven.browser

import android.app.role.RoleManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.isVisible
import androidx.preference.Preference
import androidx.preference.PreferenceFragmentCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.materialswitch.MaterialSwitch
import java.text.DateFormat
import java.util.Date

private val TYPES = listOf("http", "https", "socks5", "socks4")

private fun rowHolder(parent: ViewGroup) =
    object : RecyclerView.ViewHolder(android.view.LayoutInflater.from(parent.context).inflate(R.layout.item_row, parent, false)) {}

// ============================================================================ Proxys
class ProxyActivity : AppCompatActivity() {
    private lateinit var list: RecyclerView
    private lateinit var sw: MaterialSwitch
    private lateinit var status: TextView
    private val testing = mutableSetOf<String>()
    private val listener: () -> Unit = { refresh() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_proxy)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        list = findViewById(R.id.list)
        sw = findViewById(R.id.proxySwitch)
        status = findViewById(R.id.proxyStatus)
        list.layoutManager = LinearLayoutManager(this)
        list.adapter = Adapter()
        findViewById<View>(R.id.fabAdd).setOnClickListener { edit(null) }
        findViewById<View>(R.id.btnImport).setOnClickListener { importDialog() }
        findViewById<View>(R.id.btnTestAll).setOnClickListener { ProxyManager.testAll() }
        val bypass = findViewById<EditText>(R.id.bypass)
        bypass.setText(ProxyManager.bypass.joinToString("\n"))
        bypass.setOnFocusChangeListener { _, focused -> if (!focused) ProxyManager.setBypassRules(bypass.text.lines()) }
        sw.setOnClickListener {
            if (sw.isChecked) ProxyManager.enable { ok -> if (!ok) Toast.makeText(this, R.string.proxy_all_failed, Toast.LENGTH_LONG).show() }
            else ProxyManager.disable()
        }
        ProxyManager.addListener(listener)
        if (intent.getBooleanExtra("add", false)) edit(null)
        refresh()
    }

    override fun onPause() {
        super.onPause()
        ProxyManager.setBypassRules(findViewById<EditText>(R.id.bypass).text.lines())
    }

    override fun onDestroy() {
        ProxyManager.removeListener(listener)
        super.onDestroy()
    }

    override fun onSupportNavigateUp(): Boolean {
        finish()
        return true
    }

    private fun refresh() {
        val active = ProxyManager.active
        sw.isChecked = active != null
        sw.isEnabled = ProxyManager.supported && ProxyManager.servers.isNotEmpty() && !ProxyManager.busy
        sw.setText(if (active != null) R.string.proxy_on else R.string.proxy_off)
        status.text = when {
            !ProxyManager.supported -> getString(R.string.proxy_unsupported)
            active != null -> listOfNotNull(active.name, active.lastIp?.let { getString(R.string.proxy_visible_ip, it) }).joinToString(" · ") + "\n" + getString(R.string.proxy_only_raven)
            else -> getString(R.string.proxy_only_raven)
        }
        list.adapter?.notifyDataSetChanged()
    }

    private inner class Adapter : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
        override fun getItemCount() = ProxyManager.servers.size
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = rowHolder(parent)
        override fun onBindViewHolder(h: RecyclerView.ViewHolder, pos: Int) {
            val p = ProxyManager.servers[pos]
            val v = h.itemView
            v.findViewById<TextView>(R.id.title).text = listOfNotNull(p.country, p.name).joinToString("  ")
            v.findViewById<TextView>(R.id.subtitle).text = buildString {
                append("${p.type}://")
                if (p.username != null) append("${p.username}@")
                append("${p.host}:${p.port}")
                when {
                    p.id in testing -> append("\n").append(getString(R.string.proxy_testing))
                    p.lastError != null -> append("\n✕ ").append(p.lastError)
                    p.lastLatency != null -> append("\n${p.lastLatency} ms").append(p.lastIp?.let { " · " + getString(R.string.proxy_visible_ip, it) } ?: "")
                }
            }
            v.findViewById<TextView>(R.id.subtitle).maxLines = 2
            v.findViewById<ImageView>(R.id.icon).setImageResource(if (p.id == ProxyManager.active?.id) R.drawable.ic_check else R.drawable.ic_globe)
            v.setBackgroundColor(if (p.id == ProxyManager.active?.id) ContextCompat.getColor(this@ProxyActivity, R.color.accent_soft) else 0)
            v.setOnClickListener {
                testing += p.id
                notifyItemChanged(pos)
                ProxyManager.test(p.id) { testing -= p.id; refresh() }
            }
            v.findViewById<ImageButton>(R.id.action1).apply {
                isVisible = true
                setImageResource(R.drawable.ic_edit)
                contentDescription = getString(R.string.edit)
                setOnClickListener { edit(p) }
            }
            v.findViewById<ImageButton>(R.id.action2).apply {
                isVisible = true
                setImageResource(R.drawable.ic_delete)
                contentDescription = getString(R.string.delete)
                setOnClickListener {
                    MaterialAlertDialogBuilder(this@ProxyActivity).setMessage(R.string.proxy_delete_confirm)
                        .setPositiveButton(R.string.delete) { _, _ -> ProxyManager.remove(p.id) }
                        .setNegativeButton(R.string.cancel, null).show()
                }
            }
        }
    }

    private fun edit(p: ProxyServer?) {
        val v = layoutInflater.inflate(R.layout.dialog_proxy, null)
        val name = v.findViewById<EditText>(R.id.name)
        val type = v.findViewById<Spinner>(R.id.type)
        val host = v.findViewById<EditText>(R.id.host)
        val port = v.findViewById<EditText>(R.id.port)
        val user = v.findViewById<EditText>(R.id.user)
        val pass = v.findViewById<EditText>(R.id.pass)
        val country = v.findViewById<EditText>(R.id.country)
        type.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, resources.getStringArray(R.array.proxy_types))
        if (p != null) {
            name.setText(p.name); type.setSelection(TYPES.indexOf(p.type).coerceAtLeast(0)); host.setText(p.host)
            port.setText(p.port.toString()); user.setText(p.username.orEmpty()); country.setText(p.country.orEmpty())
            if (p.passwordEnc != null) pass.hint = getString(R.string.proxy_pass_keep)
        }
        val dialog = MaterialAlertDialogBuilder(this)
            .setTitle(if (p == null) R.string.proxy_add else R.string.proxy_edit)
            .setView(v)
            .setPositiveButton(R.string.save, null)
            .setNegativeButton(R.string.cancel, null)
            .show()
        dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val portNum = port.text.toString().toIntOrNull()
            if (host.text.isBlank() || portNum == null || portNum !in 1..65535) {
                host.error = if (host.text.isBlank()) getString(R.string.proxy_host) else null
                port.error = if (portNum == null || portNum !in 1..65535) getString(R.string.proxy_port) else null
                return@setOnClickListener
            }
            val pw = pass.text.toString()
            ProxyManager.saveServer(
                p?.id, name.text.toString(), TYPES[type.selectedItemPosition], host.text.toString(), portNum,
                user.text.toString(), if (p != null && pw.isEmpty()) null else pw, country.text.toString(),
            )
            dialog.dismiss()
        }
    }

    private fun importDialog() {
        val box = android.widget.LinearLayout(this).apply { orientation = android.widget.LinearLayout.VERTICAL; setPadding(56, 8, 56, 0) }
        val text = EditText(this).apply {
            hint = getString(R.string.proxy_import_hint)
            minLines = 5
            gravity = android.view.Gravity.TOP
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE or android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        val type = Spinner(this).apply { adapter = ArrayAdapter(this@ProxyActivity, android.R.layout.simple_spinner_dropdown_item, resources.getStringArray(R.array.proxy_types)) }
        box.addView(text); box.addView(type)
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.proxy_import)
            .setView(box)
            .setPositiveButton(R.string.import_) { _, _ ->
                val n = ProxyManager.importList(text.text.toString(), TYPES[type.selectedItemPosition])
                Toast.makeText(this, getString(R.string.proxy_imported, n), Toast.LENGTH_LONG).show()
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }
}

// ============================================================================ Historique / favoris
class ListActivity : AppCompatActivity() {
    private var items: List<Entry> = emptyList()
    private lateinit var mode: String
    private lateinit var list: RecyclerView
    private lateinit var empty: TextView
    private var query = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_list)
        mode = intent.getStringExtra("mode") ?: "history"
        title = getString(if (mode == "history") R.string.history else R.string.bookmarks)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        list = findViewById(R.id.list)
        empty = findViewById(R.id.empty)
        empty.setText(if (mode == "history") R.string.history_empty else R.string.bookmarks_empty)
        list.layoutManager = LinearLayoutManager(this)
        list.adapter = Adapter()
        findViewById<EditText>(R.id.search).addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                query = s.toString(); load()
            }
        })
        load()
    }

    private fun load() {
        io.execute {
            val r = if (mode == "history") Db.history(query) else Db.bookmarks(query)
            runOnUiThread {
                items = r
                empty.isVisible = r.isEmpty()
                list.adapter?.notifyDataSetChanged()
            }
        }
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        if (mode == "history") menu.add(0, 1, 0, R.string.clear_history)
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        if (item.itemId == 1) {
            MaterialAlertDialogBuilder(this).setMessage(getString(R.string.clear_history) + " ?")
                .setPositiveButton(R.string.delete) { _, _ -> io.execute { Db.clearHistory(); load() } }
                .setNegativeButton(R.string.cancel, null).show()
            return true
        }
        return super.onOptionsItemSelected(item)
    }

    override fun onSupportNavigateUp(): Boolean {
        finish()
        return true
    }

    private inner class Adapter : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
        private val fmt = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
        override fun getItemCount() = items.size
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = rowHolder(parent)
        override fun onBindViewHolder(h: RecyclerView.ViewHolder, pos: Int) {
            val e = items[pos]
            val v = h.itemView
            v.findViewById<TextView>(R.id.title).text = e.title.ifEmpty { e.url }
            v.findViewById<TextView>(R.id.subtitle).text = if (mode == "history") "${fmt.format(Date(e.time))} · ${hostOf(e.url)}" else e.url
            v.findViewById<ImageView>(R.id.icon).setImageResource(if (mode == "history") R.drawable.ic_history else R.drawable.ic_star)
            v.setOnClickListener {
                setResult(RESULT_OK, Intent().putExtra("url", e.url))
                finish()
            }
            v.findViewById<ImageButton>(R.id.action1).apply {
                isVisible = true
                setImageResource(R.drawable.ic_delete)
                contentDescription = getString(R.string.delete)
                setOnClickListener {
                    io.execute {
                        if (mode == "history") Db.deleteHistory(e.id) else Db.deleteBookmark(e.id)
                        load()
                    }
                }
            }
        }
    }
}

// ============================================================================ Paramètres
class SettingsActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        if (savedInstanceState == null) supportFragmentManager.beginTransaction().replace(android.R.id.content, Fragment()).commit()
    }

    override fun onSupportNavigateUp(): Boolean {
        finish()
        return true
    }

    class Fragment : PreferenceFragmentCompat() {
        override fun onCreatePreferences(savedInstanceState: Bundle?, rootKey: String?) {
            setPreferencesFromResource(R.xml.preferences, rootKey)
            findPreference<Preference>("theme")?.setOnPreferenceChangeListener { _, _ ->
                view?.post { Prefs.applyTheme() }
                true
            }
            findPreference<Preference>("about")?.summary = getString(R.string.version, BuildConfig.VERSION_NAME) +
                " · WebView " + (WebView.getCurrentWebViewPackage()?.versionName ?: "?")
            findPreference<Preference>("default_browser")?.setOnPreferenceClickListener {
                val ctx = requireContext()
                val intent = if (Build.VERSION.SDK_INT >= 29) {
                    val rm = ctx.getSystemService(RoleManager::class.java)
                    if (rm.isRoleAvailable(RoleManager.ROLE_BROWSER) && !rm.isRoleHeld(RoleManager.ROLE_BROWSER)) rm.createRequestRoleIntent(RoleManager.ROLE_BROWSER)
                    else Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)
                } else Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)
                runCatching { startActivity(intent) }
                true
            }
            findPreference<Preference>("clear_data")?.setOnPreferenceClickListener {
                MaterialAlertDialogBuilder(requireContext()).setMessage(R.string.clear_data_confirm)
                    .setPositiveButton(R.string.delete) { _, _ ->
                        io.execute { Db.clearHistory() }
                        CookieManager.getInstance().removeAllCookies(null)
                        WebStorage.getInstance().deleteAllData()
                        WebView(requireContext()).apply { clearCache(true); destroy() }
                        Toast.makeText(requireContext(), R.string.data_cleared, Toast.LENGTH_SHORT).show()
                    }
                    .setNegativeButton(R.string.cancel, null).show()
                true
            }
        }
    }
}
