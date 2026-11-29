package com.example.ui

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Timer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.example.data.LocalFileHelper
import com.example.model.DiscoveredDevice
import com.example.model.LocalNetworkStatus
import com.example.model.SessionPhase
import com.example.qr.QrScannerDialogOverlay
import com.example.ui.theme.JetBrainsMonoFamily
import com.example.ui.theme.LocalLiquidGlassColors
import com.example.viewmodel.ReceiveUiState

@Composable
fun ReceiveScreen(
    uiState: ReceiveUiState,
    networkStatus: LocalNetworkStatus,
    discoveredDevices: List<DiscoveredDevice>,
    discoveryStatus: String,
    onRefreshDiscovery: () -> Unit,
    onSelectDevice: (DiscoveredDevice) -> Unit,
    onHostChange: (String) -> Unit,
    onPortChange: (String) -> Unit,
    onCodeChange: (String) -> Unit,
    onQrScanned: (String) -> Unit,
    onConnect: () -> Unit,
    onAcceptFiles: () -> Unit,
    onRejectFiles: () -> Unit,
    onTogglePause: () -> Unit,
    onCancel: () -> Unit,
    onReset: () -> Unit,
    onStartReceiveHost: () -> Unit,
    onStopReceiveHost: () -> Unit,
    onApproveUploadPeer: (String) -> Unit,
    onDenyUploadPeer: (String) -> Unit,
    onBack: () -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    val context = LocalContext.current
    val scroll = rememberScrollState()

    var showScanner by remember { mutableStateOf(false) }
    var showCameraRationale by remember { mutableStateOf(false) }

    val cameraLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) showScanner = true
    }

    fun openQrScannerWithExplanation() {
        val granted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) {
            showScanner = true
        } else {
            showCameraRationale = true
        }
    }

    if (showCameraRationale) {
        AlertDialog(
            onDismissRequest = { showCameraRationale = false },
            title = { Text("Camera Permission for QR Scan") },
            text = {
                Text(
                    "DropLink uses your camera strictly to scan the sender's local Wi-Fi QR code. No photos or videos are recorded or uploaded."
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    showCameraRationale = false
                    cameraLauncher.launch(Manifest.permission.CAMERA)
                }) {
                    Text("Continue")
                }
            },
            dismissButton = {
                TextButton(onClick = { showCameraRationale = false }) {
                    Text("Not Now")
                }
            }
        )
    }

    Box(modifier = Modifier.fillMaxSize()) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .systemBarsPadding(),
            contentAlignment = Alignment.TopCenter
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 580.dp)
                    .fillMaxSize()
                    .verticalScroll(scroll)
                    .padding(horizontal = 20.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                // Header: Back + Receive Files title, with Wi-Fi connection & IP directly underneath
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        IconButton(
                            onClick = onBack,
                            modifier = Modifier
                                .size(48.dp)
                                .clip(CircleShape)
                                .background(glass.glassSurface)
                                .border(1.dp, glass.glassBorderTop, CircleShape)
                                .testTag("receive_back_button")
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = "Back",
                                tint = glass.textPrimary
                            )
                        }
                        Spacer(modifier = Modifier.width(12.dp))
                        Text(
                            text = "Receive Files",
                            style = MaterialTheme.typography.headlineSmall,
                            color = glass.textPrimary
                        )
                    }

                    WifiStatusPill(
                        status = networkStatus,
                        onClick = onRefreshDiscovery,
                        modifier = Modifier.testTag("receive_wifi_status_pill")
                    )
                }

                uiState.errorMessage?.let { err ->
                    LiquidGlassCard(tintColor = glass.errorSoft) {
                        Text(
                            text = err,
                            style = MaterialTheme.typography.bodyMedium,
                            color = glass.error
                        )
                        if (uiState.isClientIsolationHint) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = "Tip: Public/hotel/office Wi-Fi often enables AP Client Isolation. Try a personal mobile hotspot or home Wi-Fi.",
                                style = MaterialTheme.typography.labelMedium,
                                color = glass.textSecondary
                            )
                        }
                    }
                }

                val phase = uiState.progress.phase
                if (uiState.isWaitingApproval) {
                    LiquidGlassCard(elevated = true) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(14.dp)
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(28.dp), color = glass.accent)
                            Column {
                                Text("Waiting for Sender Approval", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                                Text(
                                    text = "Connected to ${uiState.senderName}. Ask sender to tap Approve.",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = glass.textSecondary
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(12.dp))
                        OutlinedButton(
                            onClick = onCancel,
                            modifier = Modifier.fillMaxWidth().height(48.dp),
                            shape = RoundedCornerShape(16.dp)
                        ) {
                            Text("Cancel")
                        }
                    }
                } else if (uiState.previewFiles.isNotEmpty() && phase == SessionPhase.APPROVAL_PENDING) {
                    // File details preview & Accept / Reject
                    val totalBytes = uiState.previewFiles.sumOf { it.sizeBytes }
                    LiquidGlassCard(elevated = true) {
                        Text(
                            text = "Incoming from ${uiState.senderName}",
                            style = MaterialTheme.typography.titleMedium,
                            color = glass.textPrimary
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = "${uiState.previewFiles.size} file(s) · ${LocalFileHelper.formatBytes(totalBytes)}",
                            style = MaterialTheme.typography.labelLarge,
                            color = glass.accent
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            uiState.previewFiles.forEach { f ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(16.dp))
                                        .background(glass.glassSurface)
                                        .padding(10.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    FileTypeBadge(f.mimeType, f.extension)
                                    Spacer(modifier = Modifier.width(10.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(f.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text(
                                            text = "${LocalFileHelper.formatBytes(f.sizeBytes)} · ${f.mimeType}",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = glass.textSecondary
                                        )
                                    }
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            OutlinedButton(
                                onClick = onRejectFiles,
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("reject_transfer_button"),
                                shape = RoundedCornerShape(16.dp),
                                border = BorderStroke(1.dp, glass.error.copy(alpha = 0.5f)),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = glass.error)
                            ) {
                                Text("Reject")
                            }
                            Button(
                                onClick = onAcceptFiles,
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("accept_transfer_button"),
                                shape = RoundedCornerShape(16.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = glass.accent)
                            ) {
                                Text("Accept & Save", color = Color.White)
                            }
                        }
                    }
                } else if (phase == SessionPhase.TRANSFERRING || phase == SessionPhase.PAUSED || phase == SessionPhase.COMPLETED || phase == SessionPhase.FAILED) {
                    TransferProgressCard(
                        progress = uiState.progress,
                        onTogglePause = if (phase == SessionPhase.TRANSFERRING || phase == SessionPhase.PAUSED) {
                            onTogglePause
                        } else null,
                        onCancel = onCancel
                    )
                    if (phase == SessionPhase.COMPLETED || phase == SessionPhase.FAILED) {
                        Button(
                            onClick = onReset,
                            modifier = Modifier.fillMaxWidth().height(50.dp),
                            shape = RoundedCornerShape(18.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = glass.accent)
                        ) {
                            Text("Receive More Files", color = Color.White)
                        }
                    }
                } else {
                    // QR Scan + Nearby Devices + Manual 6-digit Code Entry
                    Button(
                        onClick = { openQrScannerWithExplanation() },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(54.dp)
                            .testTag("scan_qr_button"),
                        shape = RoundedCornerShape(20.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = glass.accent)
                    ) {
                        Icon(Icons.Rounded.QrCodeScanner, contentDescription = null, tint = Color.White)
                        Spacer(modifier = Modifier.width(10.dp))
                        Text("Scan QR Code", style = MaterialTheme.typography.titleMedium, color = Color.White)
                    }

                    // Nearby Discovered Devices
                    LiquidGlassCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column {
                                Text("Nearby on Wi-Fi", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                                Text(discoveryStatus, style = MaterialTheme.typography.labelMedium, color = glass.textSecondary)
                            }
                            IconButton(onClick = onRefreshDiscovery, modifier = Modifier.size(48.dp)) {
                                Icon(Icons.Rounded.Refresh, contentDescription = "Refresh nearby devices", tint = glass.accent)
                            }
                        }
                        if (discoveredDevices.isNotEmpty()) {
                            Spacer(modifier = Modifier.height(10.dp))
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                discoveredDevices.forEach { dev ->
                                    val selected = uiState.hostInput == dev.host && uiState.portInput == dev.port.toString()
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(16.dp))
                                            .background(if (selected) glass.accentSoft else glass.glassSurface)
                                            .border(
                                                1.dp,
                                                if (selected) glass.accent else glass.glassBorderBottom,
                                                RoundedCornerShape(16.dp)
                                            )
                                            .clickable { onSelectDevice(dev) }
                                            .padding(12.dp),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Icon(Icons.Rounded.Devices, contentDescription = null, tint = glass.accent)
                                        Spacer(modifier = Modifier.width(10.dp))
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(dev.deviceName, style = MaterialTheme.typography.bodyLarge, color = glass.textPrimary)
                                            Text(
                                                text = "${dev.deviceType} · ${dev.host}:${dev.port}",
                                                style = MaterialTheme.typography.labelMedium,
                                                color = glass.textSecondary
                                            )
                                        }
                                        if (selected) {
                                            Text("Selected", style = MaterialTheme.typography.labelMedium, color = glass.accent)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Manual Code + Local IP Input
                    LiquidGlassCard(elevated = true) {
                        Text("Enter 6-Digit Code", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                        Spacer(modifier = Modifier.height(10.dp))
                        SixDigitCodeInput(code = uiState.codeInput, onCodeChange = onCodeChange)
                        Spacer(modifier = Modifier.height(14.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            OutlinedTextField(
                                value = uiState.hostInput,
                                onValueChange = onHostChange,
                                label = { Text("Sender IP (optional on same Wi-Fi)") },
                                placeholder = { Text("Auto-detect or 192.168.1.x") },
                                singleLine = true,
                                modifier = Modifier
                                    .weight(2f)
                                    .testTag("sender_host_input"),
                                shape = RoundedCornerShape(16.dp)
                            )
                            OutlinedTextField(
                                value = uiState.portInput,
                                onValueChange = onPortChange,
                                label = { Text("Port") },
                                singleLine = true,
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("sender_port_input"),
                                shape = RoundedCornerShape(16.dp)
                            )
                        }
                        Spacer(modifier = Modifier.height(14.dp))
                        Button(
                            onClick = onConnect,
                            enabled = !uiState.isConnecting,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(50.dp)
                                .testTag("connect_receive_button"),
                            shape = RoundedCornerShape(18.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = glass.accent)
                        ) {
                            if (uiState.isConnecting) {
                                CircularProgressIndicator(modifier = Modifier.size(20.dp), color = Color.White, strokeWidth = 2.dp)
                                Spacer(modifier = Modifier.width(8.dp))
                            }
                            Text("Connect & Receive", color = Color.White)
                        }
                    }

                    // Host Receive Session for Web Sender uploads
                    val rxHost = uiState.receiveHost
                    rxHost.pendingPeers.forEach { peer ->
                        PeerApprovalCard(
                            peer = peer,
                            subtitle = "Verified 6-digit code. Approve before sender exposes filenames or uploads bytes.",
                            onApprove = { onApproveUploadPeer(peer.peerId) },
                            onDeny = { onDenyUploadPeer(peer.peerId) }
                        )
                    }

                    LiquidGlassCard(modifier = Modifier.fillMaxWidth()) {
                        if (!rxHost.active) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("Receive from Web App", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                                    Text(
                                        text = "Generate a 6-digit code & QR so the DropLink website can send files to this phone.",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = glass.textSecondary
                                    )
                                }
                            }
                            Spacer(modifier = Modifier.height(12.dp))
                            OutlinedButton(
                                onClick = onStartReceiveHost,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(48.dp)
                                    .testTag("start_receive_host_button"),
                                shape = RoundedCornerShape(16.dp)
                            ) {
                                Icon(Icons.Rounded.QrCode2, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(8.dp))
                                Text("Show Receive Code & QR")
                            }
                        } else {
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text("Ready for Web Sender", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Icon(Icons.Rounded.Timer, contentDescription = "Code expiry", tint = glass.accent, modifier = Modifier.size(16.dp))
                                        Text(
                                            text = LocalFileHelper.formatDuration(rxHost.remainingExpirySec),
                                            style = TextStyle(fontFamily = JetBrainsMonoFamily, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = glass.accent)
                                        )
                                    }
                                }
                                Spacer(modifier = Modifier.height(12.dp))
                                rxHost.qrBitmap?.let { bmp ->
                                    Box(
                                        modifier = Modifier
                                            .size(180.dp)
                                            .clip(RoundedCornerShape(22.dp))
                                            .background(Color.White)
                                            .border(1.dp, glass.glassBorderBottom, RoundedCornerShape(22.dp))
                                            .padding(10.dp)
                                    ) {
                                        Image(bitmap = bmp.asImageBitmap(), contentDescription = "Receive QR code", modifier = Modifier.fillMaxSize())
                                    }
                                }
                                Spacer(modifier = Modifier.height(12.dp))
                                SixDigitCodeDisplay(code = rxHost.secretCode)
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(14.dp))
                                        .background(glass.glassSurface)
                                        .border(1.dp, glass.glassBorderBottom, RoundedCornerShape(14.dp))
                                        .padding(horizontal = 12.dp, vertical = 8.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        text = if (rxHost.approvedPeerName != null) "Connected: ${rxHost.approvedPeerName}" else "Waiting for connection",
                                        style = MaterialTheme.typography.labelLarge,
                                        color = if (rxHost.approvedPeerName != null) glass.success else glass.accent
                                    )
                                    Text(
                                        text = "${rxHost.hostIp.ifEmpty { networkStatus.localIpAddress.orEmpty() }}:${if (rxHost.listenPort > 0) rxHost.listenPort else 53318}",
                                        style = TextStyle(fontFamily = JetBrainsMonoFamily, fontSize = 12.sp, color = glass.textSecondary)
                                    )
                                }
                                Spacer(modifier = Modifier.height(8.dp))
                                Text(
                                    text = rxHost.localUrl,
                                    style = TextStyle(fontFamily = JetBrainsMonoFamily, fontSize = 12.sp, color = glass.textSecondary),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Spacer(modifier = Modifier.height(12.dp))
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    OutlinedButton(
                                        onClick = {
                                            val cb = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                            cb.setPrimaryClip(ClipData.newPlainText("DropLink Receive Code", rxHost.secretCode))
                                            Toast.makeText(context, "Receive code copied", Toast.LENGTH_SHORT).show()
                                        },
                                        modifier = Modifier.weight(1f).height(48.dp),
                                        shape = RoundedCornerShape(16.dp)
                                    ) {
                                        Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text("Copy Code")
                                    }
                                    OutlinedButton(
                                        onClick = onStopReceiveHost,
                                        modifier = Modifier.weight(1f).height(48.dp),
                                        shape = RoundedCornerShape(16.dp),
                                        border = BorderStroke(1.dp, glass.error.copy(alpha = 0.5f)),
                                        colors = ButtonDefaults.outlinedButtonColors(contentColor = glass.error)
                                    ) {
                                        Text("Stop Host")
                                    }
                                }
                            }
                        }
                    }
                }

                // Received Verified Files List
                if (uiState.receivedFiles.isNotEmpty()) {
                    LiquidGlassCard {
                        Text("Saved to Downloads/DropLink", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                        Spacer(modifier = Modifier.height(10.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            uiState.receivedFiles.forEach { rf ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(16.dp))
                                        .background(glass.glassSurface)
                                        .padding(10.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    FileTypeBadge(rf.mimeType, rf.extension)
                                    Spacer(modifier = Modifier.width(10.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(rf.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text(
                                            text = "${LocalFileHelper.formatBytes(rf.sizeBytes)} · Verified",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = glass.success
                                        )
                                    }
                                    IconButton(
                                        onClick = { LocalFileHelper.openFile(context, rf.uriString, rf.mimeType) },
                                        modifier = Modifier.size(48.dp)
                                    ) {
                                        Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = "Open ${rf.name}", tint = glass.accent)
                                    }
                                    IconButton(
                                        onClick = { LocalFileHelper.shareFile(context, rf.uriString, rf.mimeType, rf.name) },
                                        modifier = Modifier.size(48.dp)
                                    ) {
                                        Icon(Icons.Rounded.Share, contentDescription = "Share ${rf.name}", tint = glass.textSecondary)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (showScanner) {
            QrScannerDialogOverlay(
                onQrDetected = { raw ->
                    showScanner = false
                    onQrScanned(raw)
                },
                onDismiss = { showScanner = false }
            )
        }
    }
}
