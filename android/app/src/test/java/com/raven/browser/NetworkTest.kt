package com.raven.browser

import org.junit.AfterClass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test
import java.io.File
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * Tests du code réseau du proxy (JVM, sans appareil) : un mini-site, un proxy HTTP authentifié
 * et un proxy SOCKS5 authentifié tournent en local.
 */
class NetworkTest {
    companion object {
        private val loopback: InetAddress = InetAddress.getByName("127.0.0.1")
        lateinit var site: ServerSocket
        lateinit var httpProxy: ServerSocket
        lateinit var socks: ServerSocket
        val httpHits = AtomicInteger()
        val socksHits = AtomicInteger()

        private fun readHead(inp: InputStream): String {
            val sb = StringBuilder()
            while (!sb.endsWith("\r\n\r\n")) {
                val b = inp.read()
                if (b < 0) break
                sb.append(b.toChar())
            }
            return sb.toString()
        }

        private fun serve(server: ServerSocket, handler: (Socket) -> Unit) = thread(isDaemon = true) {
            while (!server.isClosed) runCatching { val c = server.accept(); thread(isDaemon = true) { runCatching { handler(c) } } }
        }

        private fun pipe(a: Socket, b: Socket) {
            thread(isDaemon = true) { runCatching { a.getInputStream().copyTo(b.getOutputStream()) }; runCatching { b.shutdownOutput() } }
            thread(isDaemon = true) { runCatching { b.getInputStream().copyTo(a.getOutputStream()) }; runCatching { a.shutdownOutput() } }
        }

        @BeforeClass @JvmStatic
        fun startServers() {
            site = ServerSocket(0, 50, loopback)
            serve(site) { c ->
                val head = readHead(c.getInputStream())
                val path = head.substringAfter(' ').substringBefore(' ')
                val body = if (path == "/ip") """{"ip":"203.0.113.77","country":"fr"}""" else "<h1>Page de test Raven</h1>"
                c.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray())
                c.close()
            }
            httpProxy = ServerSocket(0, 50, loopback)
            serve(httpProxy) { c ->
                val head = readHead(c.getInputStream())
                val ok = head.contains("Proxy-Authorization: Basic " + b64("alice:secret".toByteArray()))
                if (!ok || !head.startsWith("CONNECT")) {
                    c.getOutputStream().write("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n".toByteArray()); c.close(); return@serve
                }
                httpHits.incrementAndGet()
                val remote = Socket(loopback, site.localPort)
                c.getOutputStream().write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray())
                pipe(c, remote)
            }
            socks = ServerSocket(0, 50, loopback)
            serve(socks) { c ->
                val i = c.getInputStream(); val o = c.getOutputStream()
                i.read(); val n = i.read(); repeat(n) { i.read() }
                o.write(byteArrayOf(5, 2))
                i.read(); val ul = i.read(); val user = String(ByteArray(ul) { i.read().toByte() })
                val pl = i.read(); val pass = String(ByteArray(pl) { i.read().toByte() })
                val good = user == "bob" && pass == "pw"
                o.write(byteArrayOf(1, if (good) 0 else 1))
                if (!good) return@serve c.close()
                i.read(); i.read(); i.read()
                when (i.read()) { 1 -> repeat(4) { i.read() }; 3 -> repeat(i.read()) { i.read() }; 4 -> repeat(16) { i.read() } }
                i.read(); i.read()
                socksHits.incrementAndGet()
                val remote = Socket(loopback, site.localPort)
                o.write(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0, 0))
                pipe(c, remote)
            }
        }

        @AfterClass @JvmStatic
        fun stop() {
            site.close(); httpProxy.close(); socks.close()
        }
    }

    private fun http() = ProxyServer("h", "HTTP test", "http", "127.0.0.1", httpProxy.localPort, username = "alice")
    private fun socks5() = ProxyServer("s", "SOCKS test", "socks5", "127.0.0.1", socks.localPort, username = "bob")

    @Test fun parsesProxyListFormats() {
        val list = parseProxyList(
            """
            # commentaire
            198.51.100.7:8080:carol:pa:ss
            socks5://bob:pw@203.0.113.5:1080
            socks4://203.0.113.6:1081/
            203.0.113.9:3128
            ligne invalide
            203.0.113.10:99999
            """.trimIndent(),
            "http",
        )
        assertEquals(4, list.size)
        assertEquals(ParsedProxy("http", "198.51.100.7", 8080, "carol", "pa:ss"), list[0])
        assertEquals(ParsedProxy("socks5", "203.0.113.5", 1080, "bob", "pw"), list[1])
        assertEquals(ParsedProxy("socks4", "203.0.113.6", 1081, null, null), list[2])
        assertEquals(ParsedProxy("http", "203.0.113.9", 3128, null, null), list[3])
    }

    @Test fun httpProxyTestWithAuth() {
        val r = ProxyNet.test(http(), "secret", host = "raven.test", port = 80, tls = false, path = "/ip")
        assertTrue(r.error, r.ok)
        assertEquals("203.0.113.77", r.ip)
        assertEquals("FR", r.country)
    }

    @Test fun httpProxyRejectsWrongPassword() {
        val r = ProxyNet.test(http(), "mauvais", host = "raven.test", port = 80, tls = false, path = "/ip")
        assertFalse(r.ok)
        assertEquals("auth", r.error)
    }

    @Test fun socks5ProxyTestWithAuth() {
        val before = socksHits.get()
        val r = ProxyNet.test(socks5(), "pw", host = "raven.test", port = 80, tls = false, path = "/ip")
        assertTrue(r.error, r.ok)
        assertEquals("203.0.113.77", r.ip)
        assertTrue(socksHits.get() > before)
    }

    @Test fun socks5RejectsWrongPassword() {
        assertFalse(ProxyNet.test(socks5(), "faux", host = "raven.test", port = 80, tls = false).ok)
    }

    /** Chemin complet utilisé par le WebView : client HTTP -> pont local (auth) -> SOCKS5 (auth) -> site. */
    @Test fun bridgeForwardsPlainHttpAndConnect() {
        val bridge = SocksBridge(socks5(), "pw")
        try {
            val auth = "Proxy-Authorization: Basic " + b64("${bridge.user}:${bridge.pass}".toByteArray()) + "\r\n"
            // Sans identifiants : 407
            Socket(loopback, bridge.port).use { s ->
                s.getOutputStream().write("GET http://raven.test/ HTTP/1.1\r\nHost: raven.test\r\n\r\n".toByteArray())
                assertTrue(readHead(s.getInputStream()).startsWith("HTTP/1.1 407"))
            }
            // Requête HTTP en clair
            Socket(loopback, bridge.port).use { s ->
                s.getOutputStream().write("GET http://raven.test/ HTTP/1.1\r\nHost: raven.test\r\n$auth\r\n".toByteArray())
                val text = s.getInputStream().readBytes().toString(Charsets.UTF_8)
                assertTrue(text, text.contains("Page de test Raven"))
            }
            // Tunnel CONNECT
            Socket(loopback, bridge.port).use { s ->
                s.getOutputStream().write("CONNECT raven.test:80 HTTP/1.1\r\nHost: raven.test:80\r\n$auth\r\n".toByteArray())
                assertTrue(readHead(s.getInputStream()).startsWith("HTTP/1.1 200"))
                s.getOutputStream().write("GET /ip HTTP/1.1\r\nHost: raven.test\r\nConnection: close\r\n\r\n".toByteArray())
                assertTrue(s.getInputStream().readBytes().toString(Charsets.UTF_8).contains("203.0.113.77"))
            }
        } finally {
            bridge.close()
        }
    }

    @Test fun addressBarInput() {
        assertEquals("https://example.com", inputToUrl("example.com", "google"))
        assertEquals("http://192.168.1.1:8080", inputToUrl("192.168.1.1:8080", "google"))
        assertEquals("http://localhost:3000/x", inputToUrl("localhost:3000/x", "google"))
        assertEquals("https://www.google.com/search?q=raven%20proxy%20%C3%A9t%C3%A9", inputToUrl("raven proxy été", "google"))
        assertEquals("https://duckduckgo.com/?q=chat", inputToUrl("chat", "duckduckgo"))
    }

    @Test fun blocklistMatchesTrackersButNotSites() {
        val file = File("src/main/assets/blocklist.txt")
        AdBlocker.domains = file.readLines().filter { it.isNotEmpty() && !it.startsWith("#") }.toHashSet()
        assertTrue(AdBlocker.domains.size > 50_000)
        assertTrue(AdBlocker.isBlocked("securepubads.g.doubleclick.net"))
        assertTrue(AdBlocker.isBlocked("pagead2.googlesyndication.com"))
        assertTrue(AdBlocker.isBlocked("www.google-analytics.com"))
        assertFalse(AdBlocker.isBlocked("www.wikipedia.org"))
        assertFalse(AdBlocker.isBlocked("www.lemonde.fr"))
        assertNotNull(AdBlocker.domains)
    }
}
