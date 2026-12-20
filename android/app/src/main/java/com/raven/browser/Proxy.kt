package com.raven.browser

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.core.content.edit
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.KeyStore
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

data class ProxyServer(
    val id: String,
    var name: String,
    var type: String, // http | https | socks5 | socks4
    var host: String,
    var port: Int,
    var username: String? = null,
    var passwordEnc: String? = null,
    var country: String? = null,
    var lastLatency: Long? = null,
    var lastIp: String? = null,
    var lastError: String? = null,
) {
    val password: String? get() = Secrets.decrypt(passwordEnc)
    val hasAuth: Boolean get() = !username.isNullOrEmpty()

    fun toJson() = JSONObject().apply {
        put("id", id); put("name", name); put("type", type); put("host", host); put("port", port)
        putOpt("username", username); putOpt("passwordEnc", passwordEnc); putOpt("country", country)
        putOpt("lastLatency", lastLatency); putOpt("lastIp", lastIp); putOpt("lastError", lastError)
    }

    companion object {
        fun fromJson(o: JSONObject) = ProxyServer(
            o.getString("id"), o.optString("name"), o.optString("type", "http"), o.getString("host"), o.getInt("port"),
            o.optString("username").ifEmpty { null }, o.optString("passwordEnc").ifEmpty { null },
            o.optString("country").ifEmpty { null }, if (o.has("lastLatency")) o.getLong("lastLatency") else null,
            o.optString("lastIp").ifEmpty { null }, o.optString("lastError").ifEmpty { null },
        )
    }
}

fun b64(bytes: ByteArray): String = java.util.Base64.getEncoder().encodeToString(bytes)

data class TestResult(val ok: Boolean, val latency: Long = 0, val ip: String? = null, val country: String? = null, val error: String? = null)

/** Chiffrement des mots de passe avec une clé AES du Keystore Android (jamais exportable). */
object Secrets {
    private const val ALIAS = "raven_proxy_key"

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build(),
        )
        return gen.generateKey()
    }

    fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val out = c.iv + c.doFinal(plain.toByteArray())
        return b64(out)
    }

    fun decrypt(enc: String?): String? {
        if (enc.isNullOrEmpty()) return null
        return try {
            val raw = java.util.Base64.getDecoder().decode(enc)
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, 12)) }
            String(c.doFinal(raw, 12, raw.size - 12))
        } catch (_: Exception) {
            null
        }
    }
}

// ============================================================================ Réseau bas niveau
object ProxyNet {
    private const val TIMEOUT = 10_000
    const val TEST_HOST = "api.country.is"

    private fun readLine(input: InputStream): String {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b < 0) break
            if (b == '\n'.code) break
            if (b != '\r'.code) sb.append(b.toChar())
        }
        return sb.toString()
    }

    private fun readFully(input: InputStream, n: Int): ByteArray {
        val buf = ByteArray(n)
        var off = 0
        while (off < n) {
            val r = input.read(buf, off, n - off)
            if (r < 0) throw java.io.EOFException()
            off += r
        }
        return buf
    }

    /** Connexion SOCKS5 (avec authentification facultative) ou SOCKS4 vers host:port. */
    fun socksConnect(p: ProxyServer, host: String, port: Int, password: String? = p.password): Socket {
        val s = Socket()
        s.connect(InetSocketAddress(p.host, p.port), TIMEOUT)
        s.soTimeout = TIMEOUT
        val out = s.getOutputStream()
        val inp = s.getInputStream()
        if (p.type == "socks4") {
            // SOCKS4a : résolution du nom par le proxy.
            out.write(byteArrayOf(4, 1, (port shr 8).toByte(), port.toByte(), 0, 0, 0, 1) + (p.username ?: "").toByteArray() + byteArrayOf(0) + host.toByteArray() + byteArrayOf(0))
            val r = readFully(inp, 8)
            if (r[1].toInt() != 0x5a) throw Exception("SOCKS4 refusé")
        } else {
            val methods = if (p.hasAuth) byteArrayOf(0, 2) else byteArrayOf(0)
            out.write(byteArrayOf(5, methods.size.toByte()) + methods)
            val m = readFully(inp, 2)
            if (m[1].toInt() == 2) {
                val u = (p.username ?: "").toByteArray()
                val pw = (password ?: "").toByteArray()
                out.write(byteArrayOf(1, u.size.toByte()) + u + byteArrayOf(pw.size.toByte()) + pw)
                if (readFully(inp, 2)[1].toInt() != 0) throw Exception("auth")
            } else if (m[1].toInt() != 0) throw Exception("SOCKS5 : méthode refusée")
            val h = host.toByteArray()
            out.write(byteArrayOf(5, 1, 0, 3, h.size.toByte()) + h + byteArrayOf((port shr 8).toByte(), port.toByte()))
            val head = readFully(inp, 4)
            if (head[1].toInt() != 0) throw Exception("SOCKS5 erreur ${head[1]}")
            when (head[3].toInt()) {
                1 -> readFully(inp, 4 + 2)
                4 -> readFully(inp, 16 + 2)
                3 -> readFully(inp, (inp.read() and 0xff) + 2)
            }
        }
        s.soTimeout = 0
        return s
    }

    /** Tunnel TCP vers host:port à travers le proxy. */
    fun tunnel(p: ProxyServer, host: String, port: Int, password: String? = p.password): Socket {
        if (p.type.startsWith("socks")) return socksConnect(p, host, port, password)
        var s = Socket()
        s.connect(InetSocketAddress(p.host, p.port), TIMEOUT)
        s.soTimeout = TIMEOUT
        if (p.type == "https") s = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(s, p.host, p.port, true)
        val sb = StringBuilder("CONNECT $host:$port HTTP/1.1\r\nHost: $host:$port\r\n")
        if (p.hasAuth) {
            val cred = b64("${p.username}:${password ?: ""}".toByteArray())
            sb.append("Proxy-Authorization: Basic $cred\r\n")
        }
        sb.append("\r\n")
        s.getOutputStream().write(sb.toString().toByteArray())
        val status = readLine(s.getInputStream())
        while (readLine(s.getInputStream()).isNotEmpty()) Unit
        val code = status.split(' ').getOrNull(1)?.toIntOrNull() ?: 0
        if (code != 200) throw Exception(if (code == 407) "auth" else "HTTP $code")
        s.soTimeout = 0
        return s
    }

    /** Teste un proxy : latence, IP visible et pays (service api.country.is, en HTTPS). */
    fun test(
        p: ProxyServer,
        password: String? = p.password,
        host: String = TEST_HOST,
        port: Int = 443,
        tls: Boolean = true,
        path: String = "/",
    ): TestResult {
        val start = System.currentTimeMillis()
        return try {
            tunnel(p, host, port, password).use { raw ->
                val s: Socket = if (tls) {
                    ((SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(raw, host, port, true) as SSLSocket).also { it.startHandshake() }
                } else raw
                s.soTimeout = TIMEOUT
                s.getOutputStream().write("GET $path HTTP/1.1\r\nHost: $host\r\nUser-Agent: Raven\r\nAccept: application/json\r\nConnection: close\r\n\r\n".toByteArray())
                val text = s.getInputStream().readBytes().toString(Charsets.UTF_8)
                val body = text.substringAfter("\r\n\r\n")
                val json = body.substring(body.indexOf('{'), body.lastIndexOf('}') + 1)
                val ip = Regex("\"ip\"\\s*:\\s*\"([^\"]*)\"").find(json)?.groupValues?.get(1)
                val country = Regex("\"country\"\\s*:\\s*\"([^\"]*)\"").find(json)?.groupValues?.get(1)?.uppercase()
                TestResult(true, System.currentTimeMillis() - start, ip, country)
            }
        } catch (e: Exception) {
            TestResult(false, error = e.message ?: e.javaClass.simpleName)
        }
    }

    fun pipe(a: Socket, b: Socket) {
        fun copy(i: InputStream, o: OutputStream) = Thread {
            try {
                i.copyTo(o)
            } catch (_: Exception) {
            } finally {
                runCatching { a.close() }; runCatching { b.close() }
            }
        }.start()
        copy(a.getInputStream(), b.getOutputStream())
        copy(b.getInputStream(), a.getOutputStream())
    }
}

/** Pont local HTTP -> SOCKS : le WebView ne sait pas s'authentifier auprès d'un proxy SOCKS. */
class SocksBridge(private val target: ProxyServer, private val password: String? = target.password) {
    private val server = ServerSocket(0, 50, java.net.InetAddress.getByName("127.0.0.1"))
    val port: Int get() = server.localPort
    val user: String = UUID.randomUUID().toString().take(8)
    val pass: String = ByteArray(12).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
    private val expected = "Basic " + b64("$user:$pass".toByteArray())

    init {
        Thread({ while (!server.isClosed) runCatching { val c = server.accept(); Thread { handle(c) }.start() } }, "raven-bridge").start()
    }

    private fun handle(client: Socket) {
        try {
            val inp = client.getInputStream()
            val head = StringBuilder()
            while (!head.endsWith("\r\n\r\n")) {
                val b = inp.read()
                if (b < 0 || head.length > 64_000) return client.close()
                head.append(b.toChar())
            }
            val lines = head.toString().split("\r\n")
            val (method, target0) = lines[0].split(' ').let { it[0] to it.getOrElse(1) { "" } }
            val auth = lines.firstOrNull { it.startsWith("Proxy-Authorization:", true) }?.substringAfter(':')?.trim()
            if (auth != expected) {
                client.getOutputStream().write("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"raven\"\r\nContent-Length: 0\r\n\r\n".toByteArray())
                return client.close()
            }
            if (method.equals("CONNECT", true)) {
                val host = target0.substringBeforeLast(':')
                val port = target0.substringAfterLast(':').toIntOrNull() ?: 443
                val remote = ProxyNet.socksConnect(this.target, host, port, password)
                client.getOutputStream().write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray())
                ProxyNet.pipe(client, remote)
            } else {
                val uri = java.net.URI(target0)
                val host = uri.host ?: return client.close()
                val remote = ProxyNet.socksConnect(this.target, host, if (uri.port > 0) uri.port else 80, password)
                val path = (uri.rawPath ?: "/").ifEmpty { "/" } + (uri.rawQuery?.let { "?$it" } ?: "")
                val out = StringBuilder("$method $path ${lines[0].substringAfterLast(' ')}\r\n")
                lines.drop(1).filter { it.isNotEmpty() && !it.startsWith("Proxy-", true) && !it.startsWith("Connection:", true) }.forEach { out.append(it).append("\r\n") }
                out.append("Connection: close\r\n\r\n")
                remote.getOutputStream().write(out.toString().toByteArray())
                ProxyNet.pipe(client, remote)
            }
        } catch (_: Exception) {
            runCatching { client.close() }
        }
    }

    fun close() = runCatching { server.close() }
}

// ============================================================================ Gestionnaire
object ProxyManager {
    private val main = Handler(Looper.getMainLooper())
    private val mainExecutor = Executor { main.post(it) }
    private val listeners = mutableListOf<() -> Unit>()
    private var bridge: SocksBridge? = null

    var servers: MutableList<ProxyServer> = mutableListOf()
        private set
    var enabled = false
        private set
    var selected = "auto"
        private set
    var activeId: String? = null
        private set
    var busy = false
        private set
    var bypass: List<String> = emptyList()
        private set

    val supported: Boolean get() = WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)
    val active: ProxyServer? get() = if (enabled) servers.firstOrNull { it.id == activeId } else null

    fun init(ctx: Context) {
        val sp = Prefs.sp
        servers = runCatching {
            val arr = JSONArray(sp.getString("proxy_servers", "[]"))
            MutableList(arr.length()) { ProxyServer.fromJson(arr.getJSONObject(it)) }
        }.getOrDefault(mutableListOf())
        selected = sp.getString("proxy_selected", "auto") ?: "auto"
        bypass = sp.getString("proxy_bypass", "")!!.split('\n').filter { it.isNotBlank() }
        activeId = sp.getString("proxy_active", null)
        enabled = sp.getBoolean("proxy_enabled", false) && servers.any { it.id == activeId }
        if (enabled) apply()
        java.net.Authenticator.setDefault(object : java.net.Authenticator() {
            // Utilisé par les téléchargements faits à travers le proxy.
            override fun getPasswordAuthentication(): java.net.PasswordAuthentication? {
                val p = active ?: return null
                if (requestorType != RequestorType.PROXY && !requestingProtocol.orEmpty().startsWith("SOCKS")) return null
                return java.net.PasswordAuthentication(p.username ?: return null, (p.password ?: "").toCharArray())
            }
        })
    }

    fun addListener(l: () -> Unit) = listeners.add(l)
    fun removeListener(l: () -> Unit) = listeners.remove(l)
    private fun changed() = main.post { listeners.toList().forEach { it() } }

    private fun save() {
        Prefs.sp.edit {
            putString("proxy_servers", JSONArray(servers.map { it.toJson() }).toString())
            putString("proxy_selected", selected)
            putString("proxy_active", activeId)
            putBoolean("proxy_enabled", enabled)
            putString("proxy_bypass", bypass.joinToString("\n"))
        }
    }

    /** Identifiants à fournir au WebView quand un proxy demande une authentification (407). */
    fun credentialsFor(host: String): Pair<String, String>? {
        bridge?.let { if (host == "127.0.0.1") return it.user to it.pass }
        val p = active ?: return null
        if (p.host.equals(host, true) && p.hasAuth) return p.username!! to (p.password ?: "")
        return null
    }

    private fun apply() {
        if (!supported) return
        bridge?.close()
        bridge = null
        val p = active
        if (p == null) {
            ProxyController.getInstance().clearProxyOverride(mainExecutor) { changed() }
            return
        }
        val rule = when {
            p.type.startsWith("socks") && p.hasAuth -> {
                val b = SocksBridge(p)
                bridge = b
                "http://127.0.0.1:${b.port}"
            }
            p.type.startsWith("socks") -> "socks://${p.host}:${p.port}"
            else -> "${p.type}://${p.host}:${p.port}"
        }
        val builder = ProxyConfig.Builder().addProxyRule(rule)
        bypass.forEach { builder.addBypassRule(it) }
        ProxyController.getInstance().setProxyOverride(builder.build(), mainExecutor) { changed() }
    }

    private fun record(id: String, r: TestResult) {
        servers.firstOrNull { it.id == id }?.apply {
            lastLatency = if (r.ok) r.latency else null
            lastError = if (r.ok) null else r.error
            if (r.ok) {
                lastIp = r.ip
                if (!r.country.isNullOrEmpty()) country = r.country
            }
        }
    }

    fun test(id: String, done: (TestResult) -> Unit) {
        val p = servers.firstOrNull { it.id == id } ?: return
        io.execute {
            val r = ProxyNet.test(p)
            main.post { record(id, r); save(); changed(); done(r) }
        }
    }

    fun testAll(done: () -> Unit = {}) {
        val snapshot = servers.toList()
        busy = true
        changed()
        io.execute {
            val futures = snapshot.map { p -> io.submit(Callable { p.id to ProxyNet.test(p) }) }
            val results = futures.map { runCatching { it.get(15, TimeUnit.SECONDS) }.getOrNull() }
            main.post {
                results.filterNotNull().forEach { (id, r) -> record(id, r) }
                busy = false
                save(); changed(); done()
            }
        }
    }

    /** Active le proxy : serveur choisi, ou le plus rapide en mode automatique. */
    fun enable(sel: String = selected, exclude: String? = null, done: (Boolean) -> Unit = {}) {
        selected = sel
        if (servers.isEmpty()) return done(false)
        if (sel != "auto") {
            activeId = sel
            enabled = true
            save(); apply(); changed(); return done(true)
        }
        val candidates = servers.filter { it.id != exclude }
        busy = true
        changed()
        io.execute {
            val results = candidates.map { p -> io.submit(Callable { p to ProxyNet.test(p) }) }
                .mapNotNull { runCatching { it.get(15, TimeUnit.SECONDS) }.getOrNull() }
            main.post {
                results.forEach { (p, r) -> record(p.id, r) }
                val best = results.filter { it.second.ok }.minByOrNull { it.second.latency }?.first
                busy = false
                enabled = best != null
                activeId = best?.id
                save(); apply(); changed(); done(best != null)
            }
        }
    }

    fun disable() {
        enabled = false
        activeId = null
        save(); apply(); changed()
    }

    fun failover(done: (Boolean) -> Unit) {
        val failed = activeId
        enable("auto", failed, done)
    }

    fun saveServer(id: String?, name: String, type: String, host: String, port: Int, user: String?, pass: String?, country: String?) {
        val existing = servers.firstOrNull { it.id == id }
        val p = existing ?: ProxyServer(UUID.randomUUID().toString(), "", type, host, port).also { servers.add(it) }
        p.name = name.ifBlank { "$host:$port" }; p.type = type; p.host = host.trim(); p.port = port
        p.username = user?.trim()?.ifEmpty { null }
        if (pass != null) p.passwordEnc = if (pass.isEmpty()) null else Secrets.encrypt(pass)
        p.country = country?.trim()?.uppercase()?.take(2)?.ifEmpty { null } ?: p.country
        p.lastLatency = null; p.lastError = null
        save()
        if (p.id == activeId) apply()
        changed()
    }

    fun remove(id: String) {
        servers.removeAll { it.id == id }
        if (selected == id) selected = "auto"
        if (activeId == id) {
            enabled = false
            activeId = null
            apply()
        }
        save(); changed()
    }

    fun setBypassRules(list: List<String>) {
        bypass = list.map { it.trim() }.filter { it.isNotEmpty() }
        save()
        if (enabled) apply()
    }

    /** Importe une liste (voir [parseProxyList]) ; les doublons sont ignorés. */
    fun importList(text: String, defaultType: String): Int {
        val known = servers.map { "${it.type}|${it.host}|${it.port}|${it.username.orEmpty()}" }.toMutableSet()
        var n = 0
        for (p in parseProxyList(text, defaultType)) {
            if (!known.add("${p.type}|${p.host}|${p.port}|${p.username.orEmpty()}")) continue
            saveServer(null, "${p.host}:${p.port}", p.type, p.host, p.port, p.username, p.password, null)
            n++
        }
        return n
    }
}

data class ParsedProxy(val type: String, val host: String, val port: Int, val username: String?, val password: String?)

/** Analyse une liste : hôte:port, hôte:port:utilisateur:motdepasse, [schéma://][utilisateur:motdepasse@]hôte:port. */
fun parseProxyList(text: String, defaultType: String): List<ParsedProxy> {
    val out = mutableListOf<ParsedProxy>()
    for (raw in text.lines()) {
        val line = raw.trim()
        if (line.isEmpty() || line.startsWith("#")) continue
        var type = defaultType
        var rest = line
        Regex("^(https?|socks5h?|socks4a?|socks)://", RegexOption.IGNORE_CASE).find(line)?.let {
            val s = it.groupValues[1].lowercase()
            type = when {
                s.startsWith("socks4") -> "socks4"
                s.startsWith("socks") -> "socks5"
                else -> s
            }
            rest = line.substring(it.value.length)
        }
        rest = rest.trimEnd('/')
        var user: String? = null
        var pass: String? = null
        val host: String
        val port: Int?
        val at = rest.lastIndexOf('@')
        if (at >= 0) {
            val cred = rest.substring(0, at)
            user = cred.substringBefore(':')
            pass = if (cred.contains(':')) cred.substringAfter(':') else null
            host = rest.substring(at + 1).substringBeforeLast(':')
            port = rest.substring(at + 1).substringAfterLast(':').toIntOrNull()
        } else {
            val parts = rest.split(':')
            if (parts.size < 2) continue
            host = parts[0]
            port = parts[1].toIntOrNull()
            if (parts.size >= 4) {
                user = parts[2]
                pass = parts.drop(3).joinToString(":")
            }
        }
        if (host.isEmpty() || port == null || port !in 1..65535) continue
        out += ParsedProxy(type, host, port, user?.ifEmpty { null }, pass)
    }
    return out
}
