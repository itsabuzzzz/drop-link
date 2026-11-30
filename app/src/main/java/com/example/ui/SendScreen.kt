package com.example.ui

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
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
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.PhotoLibrary
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Timer
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.example.data.LocalFileHelper
import com.example.model.LocalNetworkStatus
import com.example.model.SessionPhase
import com.example.ui.theme.JetBrainsMonoFamily
import com.example.ui.theme.LocalLiquidGlassColors
import com.example.viewmodel.SendUiState

@Composable
fun SendScreen(
    uiState: SendUiState,
    networkStatus: LocalNetworkStatus,
    notificationsEnabled: Boolean,
    hapticEnabled: Boolean,
    onAddFiles: (List<Uri>) -> Unit,
    onRemoveFile: (String) -> Unit,
    onClearFiles: () -> Unit,
    onCreateTransfer: () -> Unit,
    onApprovePeer: (String) -> Unit,
    onDenyPeer: (String) -> Unit,
    onTogglePause: () -> Unit,
    onCancelTransfer: () -> Unit,
    onResetToPicker: () -> Unit,
    onBack: () -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scroll = rememberScrollState()
    var showNotifRationale by remember { mutableStateOf(false) }

    val docPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        if (uris.isNotEmpty()) onAddFiles(uris)
    }

    val mediaPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia()
    ) { uris ->
        if (uris.isNotEmpty()) onAddFiles(uris)
    }

    val notifPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { _ ->
        onCreateTransfer()
    }

    fun startTransferWithOptionalNotifPermission() {
        if (hapticEnabled) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        if (notificationsEnabled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                showNotifRationale = true
                return
            }
        }
        onCreateTransfer()
    }

    if (showNotifRationale) {
        AlertDialog(
            onDismissRequest = {
                showNotifRationale = false
                onCreateTransfer()
            },
            title = { Text("Transfer Progress Notifications") },
            text = {
                Text(
                    "DropLink uses a foreground notification to keep local Wi-Fi transfers reliable when you switch apps or lock your screen."
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    showNotifRationale = false
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    } else {
                        onCreateTransfer()
                    }
                }) {
                    Text("Allow")
                }
            },
            dismissButton = {
                TextButton(onClick = {
                    showNotifRationale = false
                    onCreateTransfer()
                }) {
                    Text("Continue Without")
                }
            }
        )
    }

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
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(
                        onClick = onBack,
                        modifier = Modifier
                            .size(48.dp)
                            .clip(CircleShape)
                            .background(glass.glassSurface)
                            .border(1.dp, glass.glassBorderTop, CircleShape)
                            .testTag("send_back_button")
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = "Back",
                            tint = glass.textPrimary
                        )
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    Text(
                        text = "Send Files",
                        style = MaterialTheme.typography.headlineSmall,
                        color = glass.textPrimary
                    )
                }
                WifiStatusPill(status = networkStatus)
            }

            val phase = uiState.progress.phase
            val isSessionActive = uiState.secretCode.isNotEmpty() &&
                phase != SessionPhase.IDLE &&
                phase != SessionPhase.CANCELLED

            if (!isSessionActive) {
                // Step 1: Select Files
                LiquidGlassCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { docPicker.launch(arrayOf("*/*")) }
                        .testTag("send_upload_area"),
                    elevated = true
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 10.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Box(
                            modifier = Modifier
                                .size(62.dp)
                                .clip(RoundedCornerShape(20.dp))
                                .background(glass.accentSoft),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.UploadFile,
                                contentDescription = "Select Files",
                                tint = glass.accent,
                                modifier = Modifier.size(30.dp)
                            )
                        }
                        Spacer(modifier = Modifier.height(12.dp))
                        Text(
                            text = "Tap to Select Any Files",
                            style = MaterialTheme.typography.titleMedium,
                            color = glass.textPrimary
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = "Documents, ZIPs, APKs, photos, or videos — zero storage permissions needed",
                            style = MaterialTheme.typography.bodyMedium,
                            color = glass.textSecondary
                        )
                        Spacer(modifier = Modifier.height(14.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            OutlinedButton(
                                onClick = { docPicker.launch(arrayOf("*/*")) },
                                modifier = Modifier
                                    .height(48.dp)
                                    .testTag("pick_documents_button"),
                                shape = RoundedCornerShape(16.dp)
                            ) {
                                Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Files")
                            }
                            OutlinedButton(
                                onClick = {
                                    mediaPicker.launch(
                                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)
                                    )
                                },
                                modifier = Modifier
                                    .height(48.dp)
                                    .testTag("pick_media_button"),
                                shape = RoundedCornerShape(16.dp)
                            ) {
                                Icon(Icons.Rounded.PhotoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Photos & Video")
                            }
                        }
                    }
                }

                if (uiState.isHashingFiles) {
                    LiquidGlassCard(modifier = Modifier.fillMaxWidth()) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.5.dp)
                            Text("Preparing SHA-256 verification checksums...", style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }

                if (uiState.selectedFiles.isNotEmpty()) {
                    val totalSize = uiState.selectedFiles.sumOf { it.sizeBytes }
                    LiquidGlassCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column {
                                Text(
                                    text = "Selected (${uiState.selectedFiles.size})",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = glass.textPrimary
                                )
                                Text(
                                    text = LocalFileHelper.formatBytes(totalSize),
                                    style = MaterialTheme.typography.labelLarge,
                                    color = glass.accent
                                )
                            }
                            TextButton(
                                onClick = onClearFiles,
                                modifier = Modifier.testTag("clear_files_button")
                            ) {
                                Text("Clear All", color = glass.error)
                            }
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            uiState.selectedFiles.forEach { file ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(18.dp))
                                        .background(if (glass.isDark) glass.glassSurface else Color.White.copy(alpha = 0.7f))
                                        .border(1.dp, glass.glassBorderBottom, RoundedCornerShape(18.dp))
                                        .padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    FileTypeBadge(mimeType = file.mimeType, extension = file.extension)
                                    Spacer(modifier = Modifier.width(12.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = file.name,
                                            style = MaterialTheme.typography.bodyLarge,
                                            color = glass.textPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        Text(
                                            text = "${LocalFileHelper.formatBytes(file.sizeBytes)} · ${file.extension.uppercase().ifEmpty { file.mimeType }}",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = glass.textSecondary
                                        )
                                    }
                                    IconButton(
                                        onClick = { onRemoveFile(file.id) },
                                        modifier = Modifier.size(48.dp)
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.Close,
                                            contentDescription = "Remove ${file.name}",
                                            tint = glass.textSecondary
                                        )
                                    }
                                }
                            }
                        }
                    }

                    Button(
                        onClick = { startTransferWithOptionalNotifPermission() },
                        enabled = !uiState.isHashingFiles,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(54.dp)
                            .testTag("create_transfer_button"),
                        shape = RoundedCornerShape(20.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = glass.accent)
                    ) {
                        Text(
                            text = "Create Transfer",
                            style = MaterialTheme.typography.titleMedium,
                            color = Color.White
                        )
                    }
                }

                uiState.progress.errorMessage?.let { err ->
                    LiquidGlassCard(tintColor = glass.errorSoft) {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(
                                text = err,
                                style = MaterialTheme.typography.bodyMedium,
                                color = glass.error
                            )
                            if (uiState.selectedFiles.isNotEmpty()) {
                                OutlinedButton(
                                    onClick = { onCreateTransfer() },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp)
                                        .testTag("retry_create_transfer_button"),
                                    shape = RoundedCornerShape(16.dp)
                                ) {
                                    Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text("Refresh Network & Retry")
                                }
                            }
                        }
                    }
                }
            } else {
                // Step 2: Active Session (QR Code, 6-Digit Code, Expiry, Approval, Progress)
                uiState.pendingPeers.forEach { peer ->
                    PeerApprovalCard(
                        peer = peer,
                        subtitle = "Verified 6-digit code. Approve to share file list.",
                        onApprove = { onApprovePeer(peer.peerId) },
                        onDeny = { onDenyPeer(peer.peerId) }
                    )
                }

                if (phase == SessionPhase.WAITING_FOR_RECEIVER || phase == SessionPhase.APPROVAL_PENDING) {
                    val totalQueuedBytes = uiState.selectedFiles.sumOf { it.sizeBytes }
                    val statusBadgeText = when {
                        uiState.pendingPeers.isNotEmpty() -> "Receiver Paired · Approval Needed"
                        uiState.approvedPeerName != null -> "Connected to ${uiState.approvedPeerName}"
                        else -> "Waiting for connection"
                    }
                    LiquidGlassCard(elevated = true, modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = "Transfer Session Ready",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = glass.textPrimary
                                )
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.Timer,
                                        contentDescription = "Code expiry",
                                        tint = glass.accent,
                                        modifier = Modifier.size(16.dp)
                                    )
                                    Text(
                                        text = LocalFileHelper.formatDuration(uiState.remainingExpirySec),
                                        style = TextStyle(
                                            fontFamily = JetBrainsMonoFamily,
                                            fontWeight = FontWeight.SemiBold,
                                            fontSize = 13.sp,
                                            color = glass.accent
                                        )
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(if (uiState.approvedPeerName != null) glass.successSoft else glass.accentSoft)
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = statusBadgeText,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = if (uiState.approvedPeerName != null) glass.success else glass.accent,
                                    modifier = Modifier.testTag("session_status_label")
                                )
                                Text(
                                    text = "${uiState.selectedFiles.size} file(s) · ${LocalFileHelper.formatBytes(totalQueuedBytes)}",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = glass.textSecondary
                                )
                            }

                            if (uiState.approvedPeerName != null) {
                                Spacer(modifier = Modifier.height(8.dp))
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
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = "Connected Device: ${uiState.approvedPeerName}",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = glass.textPrimary
                                        )
                                        Text(
                                            text = listOfNotNull(uiState.connectedPeerPlatform, uiState.connectedPeerIp).joinToString(" · "),
                                            style = MaterialTheme.typography.labelMedium,
                                            color = glass.textSecondary
                                        )
                                    }
                                }
                            }

                            Spacer(modifier = Modifier.height(14.dp))

                            uiState.qrBitmap?.let { bmp ->
                                Box(
                                    modifier = Modifier
                                        .size(210.dp)
                                        .clip(RoundedCornerShape(24.dp))
                                        .background(Color.White)
                                        .border(1.dp, glass.glassBorderBottom, RoundedCornerShape(24.dp))
                                        .padding(12.dp)
                                        .testTag("send_qr_image")
                                ) {
                                    Image(
                                        bitmap = bmp.asImageBitmap(),
                                        contentDescription = "Transfer QR code",
                                        modifier = Modifier.fillMaxSize()
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.height(16.dp))
                            SixDigitCodeDisplay(code = uiState.secretCode)
                            Spacer(modifier = Modifier.height(12.dp))

                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(glass.glassSurface)
                                    .border(1.dp, glass.glassBorderBottom, RoundedCornerShape(14.dp))
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "Network IP · ${networkStatus.networkLabel}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = glass.textSecondary
                                    )
                                    Text(
                                        text = uiState.hostIp.ifEmpty { networkStatus.localIpAddress.orEmpty() },
                                        style = TextStyle(fontFamily = JetBrainsMonoFamily, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = glass.textPrimary)
                                    )
                                }
                                Column(horizontalAlignment = Alignment.End) {
                                    Text("Port", style = MaterialTheme.typography.labelMedium, color = glass.textSecondary)
                                    Text(
                                        text = if (uiState.listenPort > 0) uiState.listenPort.toString() else "53318",
                                        style = TextStyle(fontFamily = JetBrainsMonoFamily, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = glass.textPrimary)
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.height(8.dp))
                            Text(
                                text = uiState.localShareUrl,
                                style = TextStyle(
                                    fontFamily = JetBrainsMonoFamily,
                                    fontSize = 12.sp,
                                    color = glass.textSecondary
                                ),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )

                            Spacer(modifier = Modifier.height(14.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                OutlinedButton(
                                    onClick = {
                                        copyToClipboard(context, "DropLink Code", uiState.secretCode)
                                        Toast.makeText(context, "6-digit code copied", Toast.LENGTH_SHORT).show()
                                    },
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(48.dp)
                                        .testTag("copy_code_button"),
                                    shape = RoundedCornerShape(16.dp)
                                ) {
                                    Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text("Copy Code")
                                }
                                OutlinedButton(
                                    onClick = {
                                        copyToClipboard(context, "DropLink URL", uiState.localShareUrl)
                                        Toast.makeText(context, "Local URL copied for iPhone/PC", Toast.LENGTH_SHORT).show()
                                    },
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(48.dp)
                                        .testTag("copy_url_button"),
                                    shape = RoundedCornerShape(16.dp)
                                ) {
                                    Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text("Copy Link")
                                }
                            }

                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedButton(
                                onClick = {
                                    val details = buildString {
                                        appendLine("DropLink Local Wi-Fi Transfer")
                                        appendLine("Code: ${uiState.secretCode}")
                                        appendLine("Network IP: ${uiState.hostIp}")
                                        appendLine("Port: ${uiState.listenPort}")
                                        append("Link: ${uiState.localShareUrl}")
                                    }
                                    copyToClipboard(context, "DropLink Connection Details", details)
                                    Toast.makeText(context, "Connection details copied", Toast.LENGTH_SHORT).show()
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(48.dp)
                                    .testTag("copy_details_button"),
                                shape = RoundedCornerShape(16.dp)
                            ) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Copy Connection Details")
                            }

                            if (phase == SessionPhase.WAITING_FOR_RECEIVER) {
                                Spacer(modifier = Modifier.height(8.dp))
                                OutlinedButton(
                                    onClick = { onCreateTransfer() },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp)
                                        .testTag("refresh_session_button"),
                                    shape = RoundedCornerShape(16.dp)
                                ) {
                                    Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text("New Code & Refresh Network IP")
                                }
                            }

                            Spacer(modifier = Modifier.height(10.dp))
                            Text(
                                text = "For iPhone Safari, Mac, or PC: scan the QR code or open the local link above on the same Wi-Fi.",
                                style = MaterialTheme.typography.labelMedium,
                                color = glass.textSecondary
                            )
                        }
                    }
                }

                if (phase == SessionPhase.TRANSFERRING ||
                    phase == SessionPhase.PAUSED ||
                    phase == SessionPhase.COMPLETED ||
                    phase == SessionPhase.FAILED ||
                    phase == SessionPhase.EXPIRED
                ) {
                    TransferProgressCard(
                        progress = uiState.progress,
                        onTogglePause = if (phase == SessionPhase.TRANSFERRING || phase == SessionPhase.PAUSED) {
                            onTogglePause
                        } else null,
                        onCancel = onCancelTransfer
                    )
                }

                if (phase == SessionPhase.WAITING_FOR_RECEIVER || phase == SessionPhase.APPROVAL_PENDING) {
                    OutlinedButton(
                        onClick = onCancelTransfer,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                            .testTag("cancel_session_button"),
                        shape = RoundedCornerShape(18.dp),
                        border = BorderStroke(1.dp, glass.error.copy(alpha = 0.5f)),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = glass.error)
                    ) {
                        Text("Cancel Transfer")
                    }
                } else if (phase == SessionPhase.COMPLETED || phase == SessionPhase.EXPIRED || phase == SessionPhase.FAILED) {
                    Button(
                        onClick = onResetToPicker,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(50.dp)
                            .testTag("send_another_button"),
                        shape = RoundedCornerShape(18.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = glass.accent)
                    ) {
                        Text("Send More Files", color = Color.White)
                    }
                }
            }
        }
    }
}

private fun copyToClipboard(context: Context, label: String, text: String) {
    val cb = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    cb.setPrimaryClip(ClipData.newPlainText(label, text))
}
