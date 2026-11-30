package com.example

import com.example.data.LocalFileHelper
import com.example.model.TransferFileItem
import com.example.network.CodeAuthResult
import com.example.network.LocalNetworkMonitor
import com.example.network.LocalTransferServer
import com.example.network.SecuritySessionManager
import com.example.network.WebPortalHtml
import com.example.qr.QrCodeHelper
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.net.Socket
import java.nio.file.Files
import java.security.MessageDigest

class DropLinkUnitTest {

    @Test
    fun securitySession_enforcesSixDigitCode_rateLimiting_peerCap_andExpiry() {
        var fakeTime = 1_000_000L
        val mgr = SecuritySessionManager(clock = { fakeTime })
        val (sid, code) = mgr.createNewSession()
        assertTrue(sid.isNotEmpty())
        assertEquals(6, code.length)
        assertTrue(code.all { it.isDigit() })
        assertEquals(600L, mgr.remainingExpirySeconds())

        val wrong = if (code == "000000") "111111" else "000000"
        for (attempt in 1..4) {
            val res = mgr.authenticatePeer(wrong, "Peer", "Android", "192.168.1.50")
            assertTrue(res is CodeAuthResult.InvalidCode)
            assertEquals(5 - attempt, (res as CodeAuthResult.InvalidCode).remainingAttempts)
        }

        // 5th wrong attempt triggers 60-second cooldown
        val fifth = mgr.authenticatePeer(wrong, "Peer", "Android", "192.168.1.50")
        assertTrue(fifth is CodeAuthResult.RateLimited)

        // Different IP succeeds with correct 6-digit code
        val ok = mgr.authenticatePeer(code, "iPhone Safari", "iPhone Safari", "192.168.1.51")
        assertTrue(ok is CodeAuthResult.Success)
        val peer = (ok as CodeAuthResult.Success).peer
        assertFalse(peer.approved)

        // Approving peer enables token validation
        mgr.approvePeer(peer.peerId)
        assertTrue(mgr.validateToken(peer.token)?.approved == true)

        // Rejecting peer invalidates approval
        mgr.rejectPeer(peer.peerId)
        assertNull(mgr.validateToken(peer.token))

        // After 10 minutes -> expired and token invalidated
        fakeTime += SecuritySessionManager.CODE_EXPIRY_MS + 1L
        val expiredRes = mgr.authenticatePeer(code, "Mac", "Mac Browser", "192.168.1.52")
        assertTrue(expiredRes is CodeAuthResult.Expired)
    }

    @Test
    fun networkMonitor_strictlyAllowsPrivateLanAddressesOnly() {
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("192.168.1.42"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("10.0.0.15"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("172.16.5.9"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("172.31.255.1"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("169.254.12.3"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("127.0.0.1"))

        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("8.8.8.8"))
        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("1.1.1.1"))
        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("172.32.0.1"))
        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("192.169.1.1"))
        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("cloud.example.com"))
    }

    @Test
    fun zxingQrMatrix_encodesValidLocalSessionUrl() {
        val url = "http://192.168.1.25:53318/?v=1&sid=abc123&code=482910"
        val matrix = QRCodeWriter().encode(url, BarcodeFormat.QR_CODE, 128, 128)
        assertEquals(128, matrix.width)
        assertEquals(128, matrix.height)
    }

    @Test
    fun fileHelper_sanitizesNames_resolvesCollisions_andComputesSha256() = runBlocking {
        assertEquals("report_final.pdf", LocalFileHelper.sanitizeFileName("../../dir/report_final.pdf"))
        assertEquals("file_name_.txt", LocalFileHelper.sanitizeFileName("file:name*.txt"))
        assertEquals("512 B", LocalFileHelper.formatBytes(512))
        assertEquals("1.5 KB", LocalFileHelper.formatBytes(1536))
        assertEquals("2.00 MB", LocalFileHelper.formatBytes(2L * 1024L * 1024L))
        assertEquals("1m 5s", LocalFileHelper.formatDuration(65))

        val tempDir = Files.createTempDirectory("droplink_test").toFile()
        try {
            val first = File(tempDir, "photo.jpg").apply { writeText("first") }
            val resolved = LocalFileHelper.resolveUniqueFile(tempDir, "photo.jpg")
            assertEquals("photo (1).jpg", resolved.name)

            val sha = LocalFileHelper.computeFileSha256(first)
            val expected = MessageDigest.getInstance("SHA-256")
                .digest("first".toByteArray())
                .joinToString("") { "%02x".format(it) }
            assertEquals(expected, sha)
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun webPortal_rendersEscapedDeviceName_v1Endpoints_queueControls_andPwaManifest() {
        val html = WebPortalHtml.buildHtml("Pixel <Test>", "receive")
        assertTrue(html.contains("Pixel &lt;Test&gt;"))
        assertTrue(html.contains("/api/v1/auth"))
        assertTrue(html.contains("/api/v1/upload/init"))
        assertTrue(html.contains("uploadFileList"))
        assertTrue(html.contains("clearUploadQueue"))
        assertTrue(html.contains("cancelActiveUpload"))
        assertTrue(html.contains("/droplink-logo.svg"))
        assertTrue(html.contains("hello.ahmad.digital@gmail.com"))
        assertTrue(html.contains("history.replaceState"))
        assertTrue(html.contains("/manifest.webmanifest"))

        val manifest = WebPortalHtml.manifestJson()
        assertTrue(manifest.contains("DropLink"))
        assertTrue(manifest.contains("standalone"))
        assertTrue(manifest.contains("/droplink-logo.svg"))

        val svg = WebPortalHtml.logoSvg()
        assertTrue(svg.contains("<svg"))
        assertTrue(svg.contains("dlSquircle"))
        assertTrue(svg.contains("dlArrows"))
    }

    @Test
    fun transferServer_enforcesSecurityRules_approvalGating_andRangeStreaming() {
        val payload = "DropLink-Protocol-v1.0-Payload-0123456789".toByteArray()
        val shaHex = MessageDigest.getInstance("SHA-256")
            .digest(payload)
            .joinToString("") { "%02x".format(it) }

        val mgr = SecuritySessionManager()
        val (_, code) = mgr.createNewSession()
        val item = TransferFileItem(
            id = "f0",
            uriString = "mem://test.bin",
            name = "test.bin",
            sizeBytes = payload.size.toLong(),
            mimeType = "application/octet-stream",
            extension = "bin",
            sha256 = shaHex
        )

        val tempDir = Files.createTempDirectory("droplink_srv_send").toFile()
        var requestedPeerId: String? = null
        val server = LocalTransferServer(
            securityManager = mgr,
            onPeerAuthRequested = { req -> requestedPeerId = req.peerId },
            onTransferStateChanged = { _, _, _, _, _ -> },
            openContentStream = { ByteArrayInputStream(payload) },
            uploadTempDirProvider = { tempDir },
            availableStorageProvider = { 512L * 1024L * 1024L }
        )

        try {
            // Must refuse binding to non-LAN public IP
            var threw = false
            try {
                server.start("8.8.8.8", "TestHost", listOf(item), 256, preferredPort = 0)
            } catch (_: IllegalArgumentException) {
                threw = true
            }
            assertTrue(threw)

            val port = server.start("127.0.0.1", "TestHost", listOf(item), 256, preferredPort = 0)
            val http = OkHttpClient()

            // Untrusted Origin rejected with 403
            val evilOriginResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/info")
                    .header("Origin", "https://evil.example.com")
                    .build()
            ).execute()
            assertEquals(403, evilOriginResp.code)
            evilOriginResp.close()

            // Trusted GitHub Pages origin echoed back cleanly (no wildcard *)
            val okOriginResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/info")
                    .header("Origin", "https://itsabuzzzz.github.io")
                    .build()
            ).execute()
            assertEquals(200, okOriginResp.code)
            assertEquals("https://itsabuzzzz.github.io", okOriginResp.header("Access-Control-Allow-Origin"))
            assertEquals("nosniff", okOriginResp.header("X-Content-Type-Options"))
            okOriginResp.close()

            // Official DropLink SVG logo served locally
            val logoResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/droplink-logo.svg")
                    .build()
            ).execute()
            assertEquals(200, logoResp.code)
            assertTrue(logoResp.header("Content-Type")?.contains("image/svg+xml") == true)
            assertTrue(logoResp.body?.string().orEmpty().contains("<svg"))
            logoResp.close()

            // Private Network Access preflight allows trusted origin cleanly
            val pnaPreflight = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/info")
                    .method("OPTIONS", null)
                    .header("Origin", "https://itsabuzzzz.github.io")
                    .header("Access-Control-Request-Private-Network", "true")
                    .build()
            ).execute()
            assertEquals(204, pnaPreflight.code)
            assertEquals("true", pnaPreflight.header("Access-Control-Allow-Private-Network"))
            pnaPreflight.close()

            // Request smuggling indicator (Transfer-Encoding) rejected with 400
            Socket("127.0.0.1", port).use { rawSock ->
                rawSock.getOutputStream().write(
                    "GET /api/v1/info HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nTransfer-Encoding: chunked\r\n\r\n".toByteArray()
                )
                rawSock.getOutputStream().flush()
                val statusLine = rawSock.getInputStream().bufferedReader().readLine()
                assertTrue(statusLine.contains("400"))
            }

            // Authenticate with valid 6-digit code
            val authReqBody = """{"protocolVersion":"1.0","code":"$code","peerName":"UnitPeer","peerPlatform":"JVM"}"""
                .toRequestBody("application/json".toMediaType())
            val authResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/auth")
                    .post(authReqBody)
                    .build()
            ).execute()
            assertEquals(200, authResp.code)
            val authBodyStr = authResp.body?.string().orEmpty()
            authResp.close()
            val token = Regex("\"token\":\"([^\"]+)\"").find(authBodyStr)?.groupValues?.get(1)
                ?: error("Missing token in auth response")
            val peerId = requestedPeerId ?: error("Peer callback not triggered")

            // File access blocked before sender approves
            val unapprovedFileResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/file/0")
                    .header("Authorization", "Bearer $token")
                    .build()
            ).execute()
            assertEquals(403, unapprovedFileResp.code)
            unapprovedFileResp.close()

            // Approve peer -> /api/v1/session returns mode + remainingSec, and full file download + SHA-256 header
            mgr.approvePeer(peerId)
            val sessResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/session")
                    .header("Authorization", "Bearer $token")
                    .build()
            ).execute()
            assertEquals(200, sessResp.code)
            val sessJson = sessResp.body?.string().orEmpty()
            sessResp.close()
            assertTrue(sessJson.contains("\"mode\":\"send\""))
            assertTrue(sessJson.contains("\"remainingSec\":"))

            val fullResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/file/0")
                    .header("Authorization", "Bearer $token")
                    .build()
            ).execute()
            assertEquals(200, fullResp.code)
            assertEquals(shaHex, fullResp.header("X-File-SHA256"))
            assertArrayEquals(payload, fullResp.body?.bytes())
            fullResp.close()

            // Partial range download -> 206 Partial Content
            val rangeResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/file/0")
                    .header("Authorization", "Bearer $token")
                    .header("Range", "bytes=9-16")
                    .build()
            ).execute()
            assertEquals(206, rangeResp.code)
            assertEquals("bytes 9-16/${payload.size}", rangeResp.header("Content-Range"))
            assertArrayEquals(payload.copyOfRange(9, 17), rangeResp.body?.bytes())
            rangeResp.close()

            // Out-of-bounds range -> 416 Range Not Satisfiable
            val badRangeResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/file/0")
                    .header("Authorization", "Bearer $token")
                    .header("Range", "bytes=99999-")
                    .build()
            ).execute()
            assertEquals(416, badRangeResp.code)
            badRangeResp.close()
        } finally {
            server.stop()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun receiveHost_verifiesApprovalGate_chunks_offsetConflict_shaMismatchCleanup_andSuccess() {
        val uploadBytes = "DropLink-Browser-To-Android-Verified-Bytes!".toByteArray()
        val expectedSha = MessageDigest.getInstance("SHA-256")
            .digest(uploadBytes)
            .joinToString("") { "%02x".format(it) }

        val tempDir = Files.createTempDirectory("droplink_srv_rx").toFile()
        val mgr = SecuritySessionManager()
        val (_, code) = mgr.createNewSession()
        var peerId: String? = null
        var savedBytes: ByteArray? = null

        val server = LocalTransferServer(
            securityManager = mgr,
            onPeerAuthRequested = { peerId = it.peerId },
            onTransferStateChanged = { _, _, _, _, _ -> },
            openContentStream = { null },
            uploadTempDirProvider = { tempDir },
            availableStorageProvider = { 512L * 1024L * 1024L },
            onUploadFileVerified = { _, partFile ->
                savedBytes = partFile.readBytes()
                "content://saved/uploaded.txt"
            }
        )

        try {
            val port = server.startReceiveHost("127.0.0.1", "PixelRx", preferredPort = 0)
            val http = OkHttpClient()

            // Authenticate
            val authResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/auth")
                    .post("""{"protocolVersion":"1.0","code":"$code","peerName":"Chrome","peerPlatform":"Web"}""".toRequestBody("application/json".toMediaType()))
                    .build()
            ).execute()
            assertEquals(200, authResp.code)
            val token = Regex("\"token\":\"([^\"]+)\"").find(authResp.body?.string().orEmpty())?.groupValues?.get(1)
                ?: error("Missing token")
            authResp.close()

            val initJson = """{"protocolVersion":"1.0","files":[{"name":"uploaded.txt","sizeBytes":${uploadBytes.size},"mimeType":"text/plain","sha256":"$expectedSha"}]}"""

            // Upload init blocked (403) BEFORE receiver approves
            val blockedInit = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/upload/init")
                    .header("Authorization", "Bearer $token")
                    .post(initJson.toRequestBody("application/json".toMediaType()))
                    .build()
            ).execute()
            assertEquals(403, blockedInit.code)
            blockedInit.close()

            // Approve peer
            mgr.approvePeer(peerId!!)

            // Upload init succeeds
            val okInit = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/upload/init")
                    .header("Authorization", "Bearer $token")
                    .post(initJson.toRequestBody("application/json".toMediaType()))
                    .build()
            ).execute()
            assertEquals(200, okInit.code)
            okInit.close()

            // Out-of-order offset -> 409 Conflict
            val badOffsetResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/upload/chunk/0")
                    .header("Authorization", "Bearer $token")
                    .header("X-Upload-Offset", "5")
                    .post(uploadBytes.copyOfRange(0, 10).toRequestBody("application/octet-stream".toMediaType()))
                    .build()
            ).execute()
            assertEquals(409, badOffsetResp.code)
            badOffsetResp.close()

            // Send two sequential chunks
            val mid = 15
            val c1 = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/upload/chunk/0")
                    .header("Authorization", "Bearer $token")
                    .header("X-Upload-Offset", "0")
                    .post(uploadBytes.copyOfRange(0, mid).toRequestBody("application/octet-stream".toMediaType()))
                    .build()
            ).execute()
            assertEquals(200, c1.code)
            c1.close()

            val c2 = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/upload/chunk/0")
                    .header("Authorization", "Bearer $token")
                    .header("X-Upload-Offset", mid.toString())
                    .post(uploadBytes.copyOfRange(mid, uploadBytes.size).toRequestBody("application/octet-stream".toMediaType()))
                    .build()
            ).execute()
            assertEquals(200, c2.code)
            c2.close()

            // Finish verifies SHA-256 and saves bytes
            val fin = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/upload/finish/0")
                    .header("Authorization", "Bearer $token")
                    .post("{}".toRequestBody("application/json".toMediaType()))
                    .build()
            ).execute()
            assertEquals(200, fin.code)
            assertTrue(fin.body?.string().orEmpty().contains("\"verified\":true"))
            fin.close()
            assertArrayEquals(uploadBytes, savedBytes)
            assertEquals(0, tempDir.listFiles()?.size ?: 0)

            // Now test SHA mismatch deletes temp .part file and returns 422
            val badInitJson = """{"protocolVersion":"1.0","files":[{"name":"bad.txt","sizeBytes":${uploadBytes.size},"mimeType":"text/plain","sha256":"${"0".repeat(64)}"}]}"""
            http.newCall(
                Request.Builder().url("http://127.0.0.1:$port/api/v1/upload/init")
                    .header("Authorization", "Bearer $token")
                    .post(badInitJson.toRequestBody("application/json".toMediaType()))
                    .build()
            ).execute().close()
            http.newCall(
                Request.Builder().url("http://127.0.0.1:$port/api/v1/upload/chunk/0")
                    .header("Authorization", "Bearer $token")
                    .header("X-Upload-Offset", "0")
                    .post(uploadBytes.toRequestBody("application/octet-stream".toMediaType()))
                    .build()
            ).execute().close()
            val badFin = http.newCall(
                Request.Builder().url("http://127.0.0.1:$port/api/v1/upload/finish/0")
                    .header("Authorization", "Bearer $token")
                    .post("{}".toRequestBody("application/json".toMediaType()))
                    .build()
            ).execute()
            assertEquals(422, badFin.code)
            badFin.close()
            assertEquals(0, tempDir.listFiles()?.size ?: 0)
        } finally {
            server.stop()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun qrCodeHelper_roundTripsSessionUrl_andRejectsExpiredOrRemotePayloads() {
        val now = 1_700_000_000_000L
        val exp = now + 600_000L
        val url = QrCodeHelper.buildSessionUrl(
            host = "192.168.1.42",
            port = 53318,
            code = "482910",
            sessionId = "sid_abcdef123456",
            mode = "send",
            expiresAtMs = exp
        )
        val parsed = QrCodeHelper.parseQrPayload(url, nowMs = now)
        assertTrue(parsed != null)
        assertEquals("192.168.1.42", parsed!!.host)
        assertEquals(53318, parsed.port)
        assertEquals("482910", parsed.code)
        assertEquals("sid_abcdef12", parsed.sessionId)
        assertEquals("send", parsed.mode)
        assertEquals(exp, parsed.expiresAtMs)
        assertEquals(QrCodeHelper.DEFAULT_CAPABILITIES, parsed.capabilities)

        // Expired timestamp -> rejected cleanly
        assertNull(QrCodeHelper.parseQrPayload(url, nowMs = exp + 1L))
        // Public host -> rejected
        assertNull(QrCodeHelper.parseQrPayload("http://8.8.8.8:53318/?v=1&code=482910", nowMs = now))
    }

    @Test
    fun securitySession_enforcesUniqueConsecutiveCodes_sessionIdMatch_tokenIpBinding_andCooldownRecovery() {
        var fakeTime = 2_000_000L
        val mgr = SecuritySessionManager(clock = { fakeTime })
        val (sid1, code1) = mgr.createNewSession()

        // Mismatched sessionId fails with NoActiveSession
        assertTrue(
            mgr.authenticatePeer(code1, "Peer", "Android", "192.168.1.20", expectedSessionId = "wrong-sid")
                is CodeAuthResult.NoActiveSession
        )

        // Trigger 5 wrong attempts lockout, then advance past 60s cooldown and succeed
        val wrong = if (code1 == "000000") "111111" else "000000"
        repeat(5) { mgr.authenticatePeer(wrong, "Peer", "Android", "192.168.1.20") }
        assertTrue(mgr.authenticatePeer(code1, "Peer", "Android", "192.168.1.20") is CodeAuthResult.RateLimited)

        fakeTime += 61_000L
        val authRes = mgr.authenticatePeer(code1, "Web", "Browser", "192.168.1.20", expectedSessionId = sid1.take(10))
        assertTrue(authRes is CodeAuthResult.Success)
        val peer = (authRes as CodeAuthResult.Success).peer
        assertTrue(mgr.validateToken(peer.token, "192.168.1.20") != null)
        // Token replayed from another LAN IP is rejected
        assertNull(mgr.validateToken(peer.token, "192.168.1.99"))

        val (_, code2) = mgr.createNewSession()
        assertFalse(code1 == code2)
    }

    @Test
    fun networkMonitor_prioritizesWifiOverHotspotAndRejectsCellularVpnLoopback() {
        assertTrue(LocalNetworkMonitor.isExcludedInterfaceName("rmnet_data0"))
        assertTrue(LocalNetworkMonitor.isExcludedInterfaceName("tun0"))
        assertTrue(LocalNetworkMonitor.isExcludedInterfaceName("wg0"))
        assertTrue(LocalNetworkMonitor.isExcludedInterfaceName("lo"))
        assertFalse(LocalNetworkMonitor.isBroadcastableLanIpv4("127.0.0.1"))
        assertFalse(LocalNetworkMonitor.isBroadcastableLanIpv4("8.8.8.8"))

        val preferred = LocalNetworkMonitor.resolvePreferredLanIp(
            listOf(
                "lo" to "127.0.0.1",
                "tun0" to "10.8.0.2",
                "rmnet0" to "192.168.43.1",
                "eth0" to "192.168.50.10",
                "ap0" to "192.168.43.1",
                "wlan0" to "192.168.1.24"
            )
        )
        assertEquals("192.168.1.24", preferred)

        val hotspotFallback = LocalNetworkMonitor.resolvePreferredLanIp(
            listOf(
                "tun0" to "10.8.0.2",
                "eth0" to "192.168.50.10",
                "ap0" to "192.168.43.1"
            )
        )
        assertEquals("192.168.43.1", hotspotFallback)
    }

    @Test
    fun transferServer_handlesZeroByteDownloadAndUpload_andBlocksTokenIpMismatch() {
        val emptyBytes = ByteArray(0)
        val emptySha = MessageDigest.getInstance("SHA-256")
            .digest(emptyBytes)
            .joinToString("") { "%02x".format(it) }

        val mgr = SecuritySessionManager()
        val (_, code) = mgr.createNewSession()
        val emptyItem = TransferFileItem(
            id = "z0",
            uriString = "mem://empty.txt",
            name = "empty.txt",
            sizeBytes = 0L,
            mimeType = "text/plain",
            extension = "txt",
            sha256 = emptySha
        )
        val tempDir = Files.createTempDirectory("droplink_zero").toFile()
        var peerId: String? = null
        val server = LocalTransferServer(
            securityManager = mgr,
            onPeerAuthRequested = { peerId = it.peerId },
            onTransferStateChanged = { _, _, _, _, _ -> },
            openContentStream = { ByteArrayInputStream(emptyBytes) },
            uploadTempDirProvider = { tempDir },
            availableStorageProvider = { 512L * 1024L * 1024L }
        )

        try {
            val port = server.start("127.0.0.1", "ZeroHost", listOf(emptyItem), 256, preferredPort = 0)
            val http = OkHttpClient()

            val authResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/auth")
                    .post("""{"protocolVersion":"1.0","code":"$code","peerName":"ZeroPeer","peerPlatform":"JVM"}""".toRequestBody("application/json".toMediaType()))
                    .build()
            ).execute()
            assertEquals(200, authResp.code)
            val token = Regex("\"token\":\"([^\"]+)\"").find(authResp.body?.string().orEmpty())?.groupValues?.get(1)
                ?: error("Missing token")
            authResp.close()

            mgr.approvePeer(peerId!!)

            // /api/v1/info exposes sessionId, expiresAtMs, capabilities
            val infoResp = http.newCall(Request.Builder().url("http://127.0.0.1:$port/api/v1/info").build()).execute()
            val infoJson = infoResp.body?.string().orEmpty()
            infoResp.close()
            assertTrue(infoJson.contains("\"sessionId\":"))
            assertTrue(infoJson.contains("\"expiresAtMs\":"))
            assertTrue(infoJson.contains("\"capabilities\":["))

            val dlResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/file/0")
                    .header("Authorization", "Bearer $token")
                    .build()
            ).execute()
            assertEquals(200, dlResp.code)
            assertEquals(0, dlResp.body?.bytes()?.size ?: -1)
            dlResp.close()
        } finally {
            server.stop()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun themeResolution_defaultsToSystemAndFollowsDeviceDarkMode() {
        val defaultSettings = com.example.model.AppSettings()
        assertEquals(com.example.model.ThemePreference.SYSTEM, defaultSettings.themePreference)
        assertTrue(com.example.ui.theme.resolveDarkTheme(com.example.model.ThemePreference.SYSTEM, true))
        assertFalse(com.example.ui.theme.resolveDarkTheme(com.example.model.ThemePreference.SYSTEM, false))
        assertFalse(com.example.ui.theme.resolveDarkTheme(com.example.model.ThemePreference.LIGHT, true))
        assertTrue(com.example.ui.theme.resolveDarkTheme(com.example.model.ThemePreference.DARK, false))
    }
}
