package com.raven.browser

import android.app.Application
import android.content.ContentValues
import android.content.Context
import android.content.SharedPreferences
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.net.Uri
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.content.edit
import androidx.preference.PreferenceManager
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

class RavenApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Prefs.init(this)
        Prefs.applyTheme()
        Db.init(this)
        AdBlocker.loadAsync(this)
        ProxyManager.init(this)
    }
}

/** Tâches d'arrière-plan (E/S disque et réseau). */
val io = Executors.newCachedThreadPool()

object Prefs {
    lateinit var sp: SharedPreferences
        private set

    fun init(ctx: Context) {
        sp = PreferenceManager.getDefaultSharedPreferences(ctx)
    }

    val searchEngine get() = sp.getString("search_engine", "google") ?: "google"
    val homepage get() = sp.getString("homepage", "")?.trim().orEmpty()
    val adblock get() = sp.getBoolean("adblock", true)
    val blockPopups get() = sp.getBoolean("block_popups", true)
    val blockThirdPartyCookies get() = sp.getBoolean("third_party_cookies", true)
    val doNotTrack get() = sp.getBoolean("dnt", true)
    val javascript get() = sp.getBoolean("javascript", true)
    val forceDark get() = sp.getBoolean("force_dark", false)

    var adblockWhitelist: Set<String>
        get() = sp.getStringSet("adblock_whitelist", emptySet()) ?: emptySet()
        set(v) = sp.edit { putStringSet("adblock_whitelist", v) }

    fun applyTheme() {
        AppCompatDelegate.setDefaultNightMode(
            when (sp.getString("theme", "system")) {
                "light" -> AppCompatDelegate.MODE_NIGHT_NO
                "dark" -> AppCompatDelegate.MODE_NIGHT_YES
                else -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
            },
        )
    }
}

private val ENGINES = mapOf(
    "google" to "https://www.google.com/search?q=%s",
    "duckduckgo" to "https://duckduckgo.com/?q=%s",
    "bing" to "https://www.bing.com/search?q=%s",
    "qwant" to "https://www.qwant.com/?q=%s",
    "startpage" to "https://www.startpage.com/do/search?q=%s",
)

/** Transforme la saisie de la barre d'adresse en URL (adresse ou recherche). */
fun inputToUrl(input: String, engine: String = Prefs.searchEngine): String {
    val text = input.trim()
    if (Regex("^(https?|file|about|data|view-source):", RegexOption.IGNORE_CASE).containsMatchIn(text)) return text
    val noSpace = !text.contains(' ')
    val local = Regex("^(localhost|\\d{1,3}(\\.\\d{1,3}){3})(:\\d+)?([/?#].*)?$", RegexOption.IGNORE_CASE).matches(text)
    val host = Regex("^[\\w-]+(\\.[\\w-]+)*\\.[a-z]{2,}(:\\d+)?([/?#].*)?$", RegexOption.IGNORE_CASE).matches(text)
    if (noSpace && local) return "http://$text"
    if (noSpace && host) return "https://$text"
    val tpl = ENGINES[engine] ?: ENGINES.getValue("google")
    return tpl.replace("%s", java.net.URLEncoder.encode(text, "UTF-8").replace("+", "%20"))
}

fun hostOf(url: String?): String = try {
    Uri.parse(url ?: "").host.orEmpty()
} catch (_: Exception) {
    ""
}

// ============================================================================ Base locale
data class Entry(val id: Long, val url: String, val title: String, val time: Long)

object Db {
    private lateinit var helper: SQLiteOpenHelper
    private val db: SQLiteDatabase get() = helper.writableDatabase

    fun init(ctx: Context) {
        helper = object : SQLiteOpenHelper(ctx, "raven.db", null, 1) {
            override fun onCreate(d: SQLiteDatabase) {
                d.execSQL("CREATE TABLE history(id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', host TEXT NOT NULL DEFAULT '', time INTEGER NOT NULL)")
                d.execSQL("CREATE INDEX history_time ON history(time)")
                d.execSQL("CREATE TABLE bookmarks(id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, title TEXT NOT NULL DEFAULT '', time INTEGER NOT NULL)")
            }

            override fun onUpgrade(d: SQLiteDatabase, o: Int, n: Int) = Unit
        }
    }

    private fun list(sql: String, args: Array<String>): List<Entry> = db.rawQuery(sql, args).use { c ->
        buildList { while (c.moveToNext()) add(Entry(c.getLong(0), c.getString(1), c.getString(2), c.getLong(3))) }
    }

    fun addVisit(url: String, title: String) {
        db.insert("history", null, ContentValues().apply {
            put("url", url); put("title", title); put("host", hostOf(url)); put("time", System.currentTimeMillis())
        })
    }

    fun updateTitle(url: String, title: String) {
        db.execSQL("UPDATE history SET title = ? WHERE id = (SELECT MAX(id) FROM history WHERE url = ?)", arrayOf(title, url))
    }

    fun history(query: String): List<Entry> {
        val q = "%$query%"
        return list("SELECT id, url, title, time FROM history WHERE url LIKE ? OR title LIKE ? ORDER BY time DESC LIMIT 500", arrayOf(q, q))
    }

    fun deleteHistory(id: Long) = db.delete("history", "id = ?", arrayOf(id.toString()))
    fun clearHistory() = db.delete("history", null, null)

    fun topSites(limit: Int = 8): List<Entry> = list(
        """SELECT MAX(id), (SELECT url FROM history h2 WHERE h2.host = h.host ORDER BY time DESC LIMIT 1),
           (SELECT title FROM history h3 WHERE h3.host = h.host ORDER BY time DESC LIMIT 1), COUNT(*)
           FROM history h WHERE host != '' AND time > ? GROUP BY host ORDER BY COUNT(*) DESC LIMIT $limit""",
        arrayOf((System.currentTimeMillis() - 30L * 86_400_000).toString()),
    )

    fun suggest(text: String): List<Entry> {
        if (text.isBlank()) return emptyList()
        val q = "%$text%"
        val b = list("SELECT id, url, title, time FROM bookmarks WHERE url LIKE ? OR title LIKE ? LIMIT 3", arrayOf(q, q))
        val h = list(
            "SELECT MAX(id), url, MAX(title), MAX(time) FROM history WHERE url LIKE ? OR title LIKE ? GROUP BY url ORDER BY COUNT(*) DESC LIMIT 6",
            arrayOf(q, q),
        )
        return (b + h).distinctBy { it.url }.take(6)
    }

    fun bookmarks(query: String): List<Entry> {
        val q = "%$query%"
        return list("SELECT id, url, title, time FROM bookmarks WHERE url LIKE ? OR title LIKE ? ORDER BY time DESC", arrayOf(q, q))
    }

    fun isBookmarked(url: String): Boolean = db.rawQuery("SELECT 1 FROM bookmarks WHERE url = ?", arrayOf(url)).use { it.moveToFirst() }

    fun toggleBookmark(url: String, title: String): Boolean {
        if (isBookmarked(url)) {
            db.delete("bookmarks", "url = ?", arrayOf(url))
            return false
        }
        db.insert("bookmarks", null, ContentValues().apply { put("url", url); put("title", title); put("time", System.currentTimeMillis()) })
        return true
    }

    fun deleteBookmark(id: Long) = db.delete("bookmarks", "id = ?", arrayOf(id.toString()))
}

// ============================================================================ Bloqueur
object AdBlocker {
    @Volatile internal var domains: Set<String> = emptySet()
    val total = AtomicLong(0)

    fun loadAsync(ctx: Context) {
        total.set(Prefs.sp.getLong("blocked_total", 0))
        io.execute {
            val set = HashSet<String>(120_000)
            ctx.assets.open("blocklist.txt").bufferedReader().useLines { lines ->
                lines.forEach { if (it.isNotEmpty() && it[0] != '#') set.add(it) }
            }
            domains = set
        }
    }

    /** Vrai si l'hôte (ou l'un de ses domaines parents) figure dans la liste. */
    fun isBlocked(host: String): Boolean {
        val d = domains
        if (d.isEmpty() || host.isEmpty()) return false
        var h = host.lowercase()
        while (true) {
            if (d.contains(h)) return true
            val dot = h.indexOf('.')
            if (dot < 0 || h.indexOf('.', dot + 1) < 0) return false
            h = h.substring(dot + 1)
        }
    }

    fun isSiteDisabled(host: String): Boolean {
        val h = host.removePrefix("www.")
        return Prefs.adblockWhitelist.any { h == it || h.endsWith(".$it") }
    }

    fun toggleSite(host: String) {
        val h = host.removePrefix("www.")
        val wl = Prefs.adblockWhitelist.toMutableSet()
        val existing = wl.firstOrNull { h == it || h.endsWith(".$it") }
        if (existing != null) wl.remove(existing) else wl.add(h)
        Prefs.adblockWhitelist = wl
    }

    fun countBlocked() {
        val n = total.incrementAndGet()
        if (n % 20 == 0L) Prefs.sp.edit { putLong("blocked_total", n) }
    }

    fun persist() = Prefs.sp.edit { putLong("blocked_total", total.get()) }
}
