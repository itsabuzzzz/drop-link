package com.example

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import com.example.data.DropLinkDatabase
import com.example.data.SettingsRepository
import com.example.model.AppSettings
import com.example.model.LocalNetworkStatus
import com.example.model.SessionPhase
import com.example.model.ThemePreference
import com.example.model.TransferDirection
import com.example.model.TransferFileItem
import com.example.model.TransferProgressState
import com.example.ui.HomeScreen
import com.example.ui.SendScreen
import com.example.ui.theme.DropLinkTheme
import com.example.ui.theme.LocalLiquidGlassColors
import com.example.viewmodel.DropLinkViewModel
import com.example.viewmodel.SendUiState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import android.os.Looper
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ExampleRobolectricTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `read string from context`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val appName = context.getString(R.string.app_name)
        assertEquals("DropLink", appName)
    }

    @Test
    fun `settings repository defaults to system auto theme`() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = SettingsRepository(context)
        assertEquals(ThemePreference.SYSTEM, AppSettings().themePreference)
        assertEquals(ThemePreference.SYSTEM, repo.settingsFlow.first().themePreference)
    }

    @Test
    @Config(qualifiers = "notnight")
    fun `auto theme resolves light palette in day mode`() {
        var isDark = true
        composeRule.setContent {
            DropLinkTheme(themePreference = ThemePreference.SYSTEM) {
                isDark = LocalLiquidGlassColors.current.isDark
            }
        }
        composeRule.waitForIdle()
        assertFalse(isDark)
    }

    @Test
    @Config(qualifiers = "night")
    fun `auto theme resolves dark palette in night mode`() {
        var isDark = false
        composeRule.setContent {
            DropLinkTheme(themePreference = ThemePreference.SYSTEM) {
                isDark = LocalLiquidGlassColors.current.isDark
            }
        }
        composeRule.waitForIdle()
        assertTrue(isDark)
    }

    @Test
    fun `send screen step 1 exposes clear all and create transfer actions`() {
        var createClicked = false
        var clearClicked = false
        val sampleFile = TransferFileItem(
            id = "1",
            uriString = "content://test/doc.pdf",
            name = "doc.pdf",
            sizeBytes = 2048L,
            mimeType = "application/pdf",
            extension = "pdf",
            sha256 = ""
        )

        composeRule.setContent {
            DropLinkTheme {
                SendScreen(
                    uiState = SendUiState(selectedFiles = listOf(sampleFile)),
                    networkStatus = LocalNetworkStatus(
                        isWifiConnected = true,
                        localIpAddress = "192.168.1.24",
                        networkLabel = "Wi-Fi Connected"
                    ),
                    notificationsEnabled = false,
                    hapticEnabled = false,
                    onAddFiles = {},
                    onRemoveFile = {},
                    onClearFiles = { clearClicked = true },
                    onCreateTransfer = { createClicked = true },
                    onApprovePeer = {},
                    onDenyPeer = {},
                    onTogglePause = {},
                    onCancelTransfer = {},
                    onResetToPicker = {},
                    onBack = {}
                )
            }
        }

        composeRule.onNodeWithText("doc.pdf").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("clear_files_button").performScrollTo().assertIsDisplayed().performClick()
        assertTrue(clearClicked)
        composeRule.onNodeWithTag("create_transfer_button").performScrollTo().assertIsDisplayed().performClick()
        assertTrue(createClicked)
    }

    @Test
    fun `send screen step 2 displays auto host qr network ip and code without manual receiver fields`() {
        val bmp = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888)
        val sampleFile = TransferFileItem(
            id = "1",
            uriString = "content://test/photo.jpg",
            name = "photo.jpg",
            sizeBytes = 4096L,
            mimeType = "image/jpeg",
            extension = "jpg",
            sha256 = ""
        )

        composeRule.setContent {
            DropLinkTheme {
                SendScreen(
                    uiState = SendUiState(
                        selectedFiles = listOf(sampleFile),
                        sessionId = "sid_1234",
                        secretCode = "482910",
                        hostIp = "192.168.1.24",
                        listenPort = 53318,
                        localShareUrl = "http://192.168.1.24:53318/?v=1&sid=sid_1234&code=482910",
                        qrBitmap = bmp,
                        remainingExpirySec = 590L,
                        progress = TransferProgressState(phase = SessionPhase.WAITING_FOR_RECEIVER)
                    ),
                    networkStatus = LocalNetworkStatus(
                        isWifiConnected = true,
                        localIpAddress = "192.168.1.24",
                        networkLabel = "Wi-Fi Connected"
                    ),
                    notificationsEnabled = false,
                    hapticEnabled = false,
                    onAddFiles = {},
                    onRemoveFile = {},
                    onClearFiles = {},
                    onCreateTransfer = {},
                    onApprovePeer = {},
                    onDenyPeer = {},
                    onTogglePause = {},
                    onCancelTransfer = {},
                    onResetToPicker = {},
                    onBack = {}
                )
            }
        }

        composeRule.onNodeWithText("Transfer Session Ready").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("session_status_label").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Waiting for connection").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("send_qr_image").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Network IP · Wi-Fi Connected").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("192.168.1.24").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("53318").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("copy_code_button").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("copy_url_button").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("copy_details_button").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("refresh_session_button").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Scan QR Code").assertDoesNotExist()
        composeRule.onNodeWithText("Enter 6-Digit Code").assertDoesNotExist()
        composeRule.onNodeWithText("Receiver Local IP").assertDoesNotExist()
        composeRule.onNodeWithText("Verify Wi-Fi").assertDoesNotExist()
    }

    @Test
    fun `home screen renders updated app screen logo`() {
        composeRule.setContent {
            DropLinkTheme {
                HomeScreen(
                    networkStatus = LocalNetworkStatus(
                        isWifiConnected = true,
                        localIpAddress = "192.168.1.24",
                        networkLabel = "Wi-Fi Connected"
                    ),
                    discoveredDevices = emptyList(),
                    discoveryStatus = "Scanning local Wi-Fi",
                    activeSendPhase = SessionPhase.IDLE,
                    activeReceivePhase = SessionPhase.IDLE,
                    onRefreshNetwork = {},
                    onNavigateSend = {},
                    onNavigateReceive = {},
                    onNavigateHistory = {},
                    onNavigateSettings = {}
                )
            }
        }

        composeRule.onNodeWithTag("app_screen_logo").assertIsDisplayed()
        composeRule.onNodeWithText("DropLink").assertIsDisplayed()
    }

    @Test
    fun `send completion automatically removes sent files from queue and saves transfer history`() = runBlocking {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val db = DropLinkDatabase.getInstance(app)
        db.transferHistoryDao().clearAll()

        val tempFile = File(app.cacheDir, "droplink_test_payload.txt").apply {
            writeText("DropLink verified transfer payload")
        }
        val viewModel = DropLinkViewModel(app)
        try {
            viewModel.addSelectedFiles(listOf(Uri.fromFile(tempFile)))
            val populated = withTimeout(5_000L) {
                viewModel.sendState.first { it.selectedFiles.isNotEmpty() }
            }
            assertEquals(1, populated.selectedFiles.size)

            val size = tempFile.length()
            viewModel.handleServerTransferProgress(
                phase = SessionPhase.COMPLETED,
                done = size,
                total = size,
                speed = size,
                msg = "Transfer Complete"
            )

            assertTrue(viewModel.sendState.value.selectedFiles.isEmpty())
            assertEquals(SessionPhase.COMPLETED, viewModel.sendState.value.progress.phase)

            val savedRecords = withContext(Dispatchers.IO) {
                withTimeout(5_000L) {
                    db.transferHistoryDao().getAllRecords().first { records ->
                        records.any {
                            it.direction == TransferDirection.SENT.name && it.fileSizeBytes == size
                        }
                    }
                }
            }
            assertTrue(savedRecords.any { it.direction == TransferDirection.SENT.name && it.verified })
            Shadows.shadowOf(Looper.getMainLooper()).idle()
        } finally {
            viewModel.clearSelectedFiles()
            tempFile.delete()
        }
    }
}

