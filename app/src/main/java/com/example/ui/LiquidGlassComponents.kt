package com.example.ui

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AudioFile
import androidx.compose.material.icons.rounded.Cancel
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.FolderZip
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.InsertDriveFile
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material.icons.rounded.VideoFile
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.material.icons.rounded.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.LocalFileHelper
import com.example.model.LocalNetworkStatus
import com.example.model.PendingPeerRequest
import com.example.model.SessionPhase
import com.example.model.TransferProgressState
import com.example.ui.theme.JetBrainsMonoFamily
import com.example.ui.theme.LocalLiquidGlassColors

@Composable
fun LiquidGlassBackground(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    Box(
        modifier = modifier
            .fillMaxSize()
            .background(
                Brush.linearGradient(
                    colors = listOf(glass.backgroundTop, glass.backgroundMid, glass.backgroundBottom),
                    start = Offset(0f, 0f),
                    end = Offset(900f, 1800f)
                )
            )
            .drawBehind {
                // Lightweight luminous specular glow spots (static, 60fps friendly)
                drawCircle(
                    brush = Brush.radialGradient(
                        colors = listOf(
                            glass.accent.copy(alpha = if (glass.isDark) 0.16f else 0.10f),
                            Color.Transparent
                        ),
                        center = Offset(size.width * 0.85f, size.height * 0.12f),
                        radius = size.width * 0.65f
                    ),
                    radius = size.width * 0.65f,
                    center = Offset(size.width * 0.85f, size.height * 0.12f)
                )
                drawCircle(
                    brush = Brush.radialGradient(
                        colors = listOf(
                            Color.White.copy(alpha = if (glass.isDark) 0.05f else 0.55f),
                            Color.Transparent
                        ),
                        center = Offset(size.width * 0.15f, size.height * 0.45f),
                        radius = size.width * 0.55f
                    ),
                    radius = size.width * 0.55f,
                    center = Offset(size.width * 0.15f, size.height * 0.45f)
                )
            }
    ) {
        content()
    }
}

@Composable
fun LiquidGlassCard(
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 26.dp,
    elevated: Boolean = false,
    tintColor: Color? = null,
    contentPadding: Dp = 20.dp,
    content: @Composable ColumnScope.() -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    val shape = RoundedCornerShape(cornerRadius)
    val fill = tintColor ?: if (elevated) glass.glassSurfaceElevated else glass.glassSurface

    Surface(
        modifier = modifier
            .shadow(
                elevation = if (elevated) 16.dp else 10.dp,
                shape = shape,
                ambientColor = glass.glassShadow,
                spotColor = glass.glassShadow
            )
            .clip(shape)
            .border(
                width = 1.dp,
                brush = Brush.verticalGradient(
                    colors = listOf(glass.glassBorderTop, glass.glassBorderBottom)
                ),
                shape = shape
            ),
        color = fill,
        shape = shape
    ) {
        Column(modifier = Modifier.padding(contentPadding), content = content)
    }
}

@Composable
fun LiquidGlassInteractiveCard(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 28.dp,
    tintColor: Color? = null,
    content: @Composable ColumnScope.() -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.975f else 1f,
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
        label = "glass_press"
    )
    val shape = RoundedCornerShape(cornerRadius)

    Surface(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .shadow(
                elevation = 14.dp,
                shape = shape,
                ambientColor = glass.glassShadow,
                spotColor = glass.glassShadow
            )
            .clip(shape)
            .border(
                width = 1.1.dp,
                brush = Brush.verticalGradient(
                    colors = listOf(glass.glassBorderTop, glass.glassBorderBottom)
                ),
                shape = shape
            )
            .clickable(
                interactionSource = interactionSource,
                indication = ripple(color = glass.accent),
                onClick = onClick
            ),
        color = tintColor ?: glass.glassSurfaceElevated,
        shape = shape
    ) {
        Column(modifier = Modifier.padding(22.dp), content = content)
    }
}

@Composable
fun DropLinkLogoMark(modifier: Modifier = Modifier, size: Dp = 42.dp) {
    val glass = LocalLiquidGlassColors.current
    val shape = RoundedCornerShape(14.dp)
    Box(
        modifier = modifier
            .size(size)
            .shadow(8.dp, shape, ambientColor = glass.accent.copy(alpha = 0.35f))
            .clip(shape)
            .background(Color(0xFF0A2445))
            .border(1.dp, Color.White.copy(alpha = 0.28f), shape)
            .testTag("app_screen_logo"),
        contentAlignment = Alignment.Center
    ) {
        Image(
            painter = painterResource(id = R.drawable.droplink_emblem_new_1796026010205),
            contentDescription = "DropLink logo",
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize()
        )
    }
}

@Composable
fun WifiStatusPill(
    status: LocalNetworkStatus,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null
) {
    val glass = LocalLiquidGlassColors.current
    val shape = RoundedCornerShape(999.dp)
    val dotColor = if (status.isWifiConnected) glass.success else glass.error
    val bg = if (status.isWifiConnected) glass.glassSurfaceElevated else glass.errorSoft

    Row(
        modifier = modifier
            .clip(shape)
            .background(bg)
            .border(1.dp, Brush.verticalGradient(listOf(glass.glassBorderTop, glass.glassBorderBottom)), shape)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Icon(
            imageVector = if (status.isWifiConnected) Icons.Rounded.Wifi else Icons.Rounded.WifiOff,
            contentDescription = status.networkLabel,
            tint = dotColor,
            modifier = Modifier.size(16.dp)
        )
        Text(
            text = if (status.isWifiConnected && status.localIpAddress != null) {
                "${status.networkLabel} · ${status.localIpAddress}"
            } else {
                status.networkLabel
            },
            style = MaterialTheme.typography.labelMedium,
            color = glass.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
fun SixDigitCodeDisplay(code: String, modifier: Modifier = Modifier) {
    val glass = LocalLiquidGlassColors.current
    val digits = code.padEnd(6, ' ').take(6)
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)
    ) {
        digits.forEach { ch ->
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(58.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(if (glass.isDark) glass.accentSoft else Color.White.copy(alpha = 0.92f))
                    .border(1.dp, glass.accent.copy(alpha = 0.35f), RoundedCornerShape(16.dp)),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = ch.toString(),
                    style = TextStyle(
                        fontFamily = JetBrainsMonoFamily,
                        fontWeight = FontWeight.Bold,
                        fontSize = 26.sp,
                        color = glass.accent
                    )
                )
            }
        }
    }
}

@Composable
fun SixDigitCodeInput(
    code: String,
    onCodeChange: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val glass = LocalLiquidGlassColors.current
    BasicTextField(
        value = code,
        onValueChange = { raw ->
            onCodeChange(raw.filter { it.isDigit() }.take(6))
        },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
        singleLine = true,
        cursorBrush = SolidColor(glass.accent),
        modifier = modifier
            .fillMaxWidth()
            .testTag("six_digit_code_input"),
        decorationBox = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                for (i in 0 until 6) {
                    val ch = code.getOrNull(i)?.toString() ?: ""
                    val isFocused = code.length == i || (code.length == 6 && i == 5)
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(56.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .background(if (glass.isDark) glass.glassSurfaceElevated else Color.White.copy(alpha = 0.92f))
                            .border(
                                width = if (isFocused) 1.8.dp else 1.dp,
                                color = if (isFocused) glass.accent else glass.glassBorderBottom,
                                shape = RoundedCornerShape(16.dp)
                            ),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = ch.ifEmpty { "•" },
                            style = TextStyle(
                                fontFamily = JetBrainsMonoFamily,
                                fontWeight = FontWeight.Bold,
                                fontSize = 24.sp,
                                color = if (ch.isEmpty()) glass.textSecondary.copy(alpha = 0.35f) else glass.textPrimary,
                                textAlign = TextAlign.Center
                            )
                        )
                    }
                }
            }
        }
    )
}

@Composable
fun PeerApprovalCard(
    peer: PendingPeerRequest,
    subtitle: String,
    onApprove: () -> Unit,
    onDeny: () -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    LiquidGlassCard(
        elevated = true,
        tintColor = glass.accentSoft.copy(alpha = 0.92f)
    ) {
        Text(
            text = "Connection Request",
            style = MaterialTheme.typography.titleMedium,
            color = glass.textPrimary
        )
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = "${peer.peerName} (${peer.peerPlatform}) · ${peer.remoteIp}",
            style = MaterialTheme.typography.bodyMedium,
            color = glass.textSecondary
        )
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = subtitle,
            style = MaterialTheme.typography.labelMedium,
            color = glass.textSecondary
        )
        Spacer(modifier = Modifier.height(14.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            OutlinedButton(
                onClick = onDeny,
                modifier = Modifier
                    .weight(1f)
                    .height(48.dp)
                    .testTag("deny_peer_button"),
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, glass.error.copy(alpha = 0.5f)),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = glass.error)
            ) {
                Text("Deny")
            }
            Button(
                onClick = onApprove,
                modifier = Modifier
                    .weight(1f)
                    .height(48.dp)
                    .testTag("approve_peer_button"),
                shape = RoundedCornerShape(16.dp),
                colors = ButtonDefaults.buttonColors(containerColor = glass.accent)
            ) {
                Text("Approve", color = Color.White)
            }
        }
    }
}

@Composable
fun TransferProgressCard(
    progress: TransferProgressState,
    onTogglePause: (() -> Unit)?,
    onCancel: () -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    LiquidGlassCard(elevated = true) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = when (progress.phase) {
                    SessionPhase.COMPLETED -> "Transfer Verified"
                    SessionPhase.PAUSED -> "Paused"
                    SessionPhase.FAILED -> "Transfer Interrupted"
                    SessionPhase.CANCELLED -> "Cancelled"
                    else -> progress.statusMessage.ifBlank { "Transferring..." }
                },
                style = MaterialTheme.typography.titleMedium,
                color = when (progress.phase) {
                    SessionPhase.COMPLETED -> glass.success
                    SessionPhase.FAILED, SessionPhase.CANCELLED -> glass.error
                    SessionPhase.PAUSED -> glass.warning
                    else -> glass.textPrimary
                },
                modifier = Modifier.weight(1f),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = "${progress.progressPercent}%",
                style = TextStyle(
                    fontFamily = JetBrainsMonoFamily,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp,
                    color = glass.accent
                )
            )
        }

        Spacer(modifier = Modifier.height(10.dp))
        LinearProgressIndicator(
            progress = { progress.progressFraction },
            modifier = Modifier
                .fillMaxWidth()
                .height(10.dp)
                .clip(RoundedCornerShape(999.dp)),
            color = if (progress.phase == SessionPhase.COMPLETED) glass.success else glass.accent,
            trackColor = glass.accent.copy(alpha = 0.14f)
        )

        Spacer(modifier = Modifier.height(10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = "${LocalFileHelper.formatBytes(progress.bytesTransferred)} / ${LocalFileHelper.formatBytes(progress.totalBytes)}",
                style = MaterialTheme.typography.labelMedium,
                color = glass.textSecondary
            )
            val rightStats = buildString {
                if (progress.speedBytesPerSec > 0L) {
                    append(LocalFileHelper.formatSpeed(progress.speedBytesPerSec))
                }
                progress.etaSeconds?.let { eta ->
                    if (isNotEmpty()) append(" · ")
                    append("~${LocalFileHelper.formatDuration(eta)} left")
                }
            }
            if (rightStats.isNotEmpty()) {
                Text(
                    text = rightStats,
                    style = TextStyle(
                        fontFamily = JetBrainsMonoFamily,
                        fontSize = 12.sp,
                        color = glass.textSecondary
                    )
                )
            }
        }

        if (progress.phase == SessionPhase.TRANSFERRING || progress.phase == SessionPhase.PAUSED) {
            Spacer(modifier = Modifier.height(14.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                if (onTogglePause != null) {
                    OutlinedButton(
                        onClick = onTogglePause,
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("pause_resume_button"),
                        shape = RoundedCornerShape(16.dp)
                    ) {
                        Icon(
                            imageVector = if (progress.phase == SessionPhase.PAUSED) Icons.Rounded.PlayArrow else Icons.Rounded.Pause,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(if (progress.phase == SessionPhase.PAUSED) "Resume" else "Pause")
                    }
                }
                OutlinedButton(
                    onClick = onCancel,
                    modifier = Modifier
                        .weight(1f)
                        .height(48.dp)
                        .testTag("cancel_transfer_button"),
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, glass.error.copy(alpha = 0.5f)),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = glass.error)
                ) {
                    Icon(Icons.Rounded.Cancel, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("Cancel")
                }
            }
        } else if (progress.phase == SessionPhase.COMPLETED) {
            Spacer(modifier = Modifier.height(10.dp))
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Icon(Icons.Rounded.CheckCircle, contentDescription = "Verified", tint = glass.success, modifier = Modifier.size(18.dp))
                Text(
                    text = "SHA-256 integrity verified",
                    style = MaterialTheme.typography.labelMedium,
                    color = glass.success
                )
            }
        }
    }
}

fun iconForMime(mimeType: String, extension: String): ImageVector {
    val m = mimeType.lowercase()
    val ext = extension.lowercase()
    return when {
        m.startsWith("image/") || ext in setOf("jpg", "jpeg", "png", "webp", "heic", "gif") -> Icons.Rounded.Image
        m.startsWith("video/") || ext in setOf("mp4", "mov", "mkv", "avi") -> Icons.Rounded.VideoFile
        m.startsWith("audio/") || ext in setOf("mp3", "m4a", "wav", "flac", "aac") -> Icons.Rounded.AudioFile
        ext in setOf("zip", "rar", "7z", "tar", "gz") -> Icons.Rounded.FolderZip
        m.contains("pdf") || ext in setOf("pdf", "doc", "docx", "txt", "md", "csv") -> Icons.Rounded.Description
        else -> Icons.Rounded.InsertDriveFile
    }
}

@Composable
fun FileTypeBadge(mimeType: String, extension: String) {
    val glass = LocalLiquidGlassColors.current
    Box(
        modifier = Modifier
            .size(42.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(glass.accentSoft),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            imageVector = iconForMime(mimeType, extension),
            contentDescription = extension.ifEmpty { "file" },
            tint = glass.accent,
            modifier = Modifier.size(22.dp)
        )
    }
}
