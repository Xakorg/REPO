package com.bandforge.app.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Bluetooth
import androidx.compose.material.icons.filled.BluetoothConnected
import androidx.compose.material.icons.filled.BluetoothDisabled
import androidx.compose.material.icons.filled.BatteryFull
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.DirectionsWalk
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Mail
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material.icons.filled.Radar
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Vibration
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.bandforge.app.model.BandStatus
import com.bandforge.app.model.FlashPhase
import com.bandforge.app.model.FlashProgress
import com.bandforge.app.model.OnboardingState
import com.bandforge.app.model.BandForgeSettings
import com.bandforge.app.ui.theme.CardBorder
import com.bandforge.app.ui.theme.CardSurface
import com.bandforge.app.ui.theme.Crimson
import com.bandforge.app.ui.theme.DimSurface
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Gold
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextPrimary
import com.bandforge.app.ui.theme.TextSecondary
import kotlin.math.min

/** Base surface used by every tab: 16dp radius, 1dp emerald-tinted border. */
@Composable
fun BandForgeCard(
    modifier: Modifier = Modifier,
    padding: Dp = 16.dp,
    content: @Composable ColumnScope.() -> Unit
) {
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        shape = RoundedCornerShape(16.dp),
        color = CardSurface,
        border = BorderStroke(1.dp, CardBorder)
    ) {
        Column(modifier = Modifier.padding(padding), content = content)
    }
}

@Composable
fun SectionHeader(
    title: String,
    subtitle: String? = null,
    trailing: @Composable (() -> Unit)? = null
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = TextPrimary
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )
            }
        }
        if (trailing != null) {
            Spacer(modifier = Modifier.width(8.dp))
            trailing()
        }
    }
}

@Composable
fun AccentPill(text: String, color: Color = Emerald) {
    Surface(
        shape = RoundedCornerShape(50),
        color = color.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, color.copy(alpha = 0.5f))
    ) {
        Text(
            text = text,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            style = MaterialTheme.typography.labelSmall,
            color = color
        )
    }
}

@Composable
fun StatusDot(color: Color, label: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .background(color, CircleShape)
        )
        Spacer(modifier = Modifier.width(6.dp))
        Text(text = label, style = MaterialTheme.typography.labelMedium, color = TextSecondary)
    }
}

@Composable
fun StatTile(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    unit: String = "",
    accent: Color = Mint
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        color = Color(0xFF0F1513),
        border = BorderStroke(1.dp, CardBorder)
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(text = label, style = MaterialTheme.typography.labelMedium, color = TextSecondary)
            Spacer(modifier = Modifier.height(2.dp))
            Row(verticalAlignment = Alignment.Bottom) {
                Text(
                    text = value,
                    style = MaterialTheme.typography.headlineSmall,
                    color = accent,
                    fontWeight = FontWeight.SemiBold
                )
                if (unit.isNotBlank()) {
                    Spacer(modifier = Modifier.width(3.dp))
                    Text(
                        text = unit,
                        style = MaterialTheme.typography.labelMedium,
                        color = TextSecondary,
                        modifier = Modifier.padding(bottom = 3.dp)
                    )
                }
            }
        }
    }
}

@Composable
fun KeyValueRow(
    key: String,
    value: String,
    valueColor: Color = TextPrimary,
    maxLines: Int = 2
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp),
        verticalAlignment = Alignment.Top
    ) {
        Text(
            text = key,
            style = MaterialTheme.typography.bodySmall,
            color = TextSecondary,
            modifier = Modifier.width(132.dp)
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            color = valueColor,
            maxLines = maxLines,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
    }
}

/** Live heart-rate / step trend line. Values are rendered normalised to their own range. */
@Composable
fun Sparkline(
    values: List<Float>,
    modifier: Modifier = Modifier,
    lineColor: Color = Mint
) {
    Canvas(modifier = modifier) {
        if (values.size < 2) return@Canvas
        val maxV = values.maxOrNull() ?: 0f
        val minV = values.minOrNull() ?: 0f
        val range = (maxV - minV).coerceAtLeast(0.0001f)
        val stepX = size.width / (values.size - 1).toFloat()
        val usable = size.height * 0.86f
        val path = Path()
        values.forEachIndexed { index, value ->
            val x = index * stepX
            val y = size.height - ((value - minV) / range) * usable - size.height * 0.07f
            if (index == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(
            path = path,
            color = lineColor,
            style = Stroke(width = 3f, cap = StrokeCap.Round, join = StrokeJoin.Round)
        )
        val lastY = size.height - ((values.last() - minV) / range) * usable - size.height * 0.07f
        drawCircle(color = lineColor, radius = 4.5f, center = Offset(size.width, lastY))
    }
}

/** Bluetooth signal radar: concentric rings plus a strength disc driven by RSSI. */
@Composable
fun SignalRadar(
    rssi: Int,
    connected: Boolean,
    modifier: Modifier = Modifier
) {
    Canvas(modifier = modifier) {
        val center = Offset(size.width / 2f, size.height / 2f)
        val maxRadius = min(size.width, size.height) / 2f
        val strength = if (connected) ((rssi + 100f) / 60f).coerceIn(0.08f, 1f) else 0f
        for (ring in 1..3) {
            drawCircle(
                color = CardBorder,
                radius = maxRadius * ring / 3f,
                center = center,
                style = Stroke(width = 1.5f)
            )
        }
        if (strength > 0f) {
            drawCircle(
                color = Emerald.copy(alpha = 0.20f),
                radius = maxRadius * strength,
                center = center
            )
            drawCircle(
                color = Mint.copy(alpha = 0.55f),
                radius = maxRadius * strength,
                center = center,
                style = Stroke(width = 2f)
            )
        }
        drawCircle(
            color = if (connected) Mint else Crimson,
            radius = 6f,
            center = center
        )
        val sweepRadius = maxRadius * 0.92f
        drawLine(
            color = if (connected) Mint.copy(alpha = 0.7f) else Crimson.copy(alpha = 0.5f),
            start = center,
            end = Offset(center.x + sweepRadius, center.y - sweepRadius * 0.35f),
            strokeWidth = 2f
        )
    }
}

@Composable
fun LabeledSlider(
    label: String,
    value: Float,
    range: ClosedFloatingPointRange<Float>,
    onValueChange: (Float) -> Unit,
    valueLabel: String,
    steps: Int = 0
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(text = label, style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
            Text(text = valueLabel, style = MaterialTheme.typography.labelMedium, color = Mint)
        }
        Slider(
            value = value,
            onValueChange = onValueChange,
            valueRange = range,
            steps = steps,
            colors = SliderDefaults.colors(
                thumbColor = Mint,
                activeTrackColor = Emerald,
                inactiveTrackColor = CardBorder
            )
        )
    }
}

@Composable
fun ActionButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    filled: Boolean = true,
    enabled: Boolean = true
) {
    if (filled) {
        Button(
            onClick = onClick,
            modifier = modifier,
            enabled = enabled,
            colors = ButtonDefaults.buttonColors(
                containerColor = Emerald,
                contentColor = Color(0xFF04120D),
                disabledContainerColor = CardBorder,
                disabledContentColor = TextSecondary
            ),
            shape = RoundedCornerShape(12.dp)
        ) {
            if (icon != null) {
                Icon(imageVector = icon, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(modifier = Modifier.width(6.dp))
            }
            Text(text = text, style = MaterialTheme.typography.labelLarge)
        }
    } else {
        OutlinedButton(
            onClick = onClick,
            modifier = modifier,
            enabled = enabled,
            border = BorderStroke(1.dp, CardBorder),
            shape = RoundedCornerShape(12.dp),
            colors = ButtonDefaults.outlinedButtonColors(
                contentColor = Mint,
                disabledContentColor = TextSecondary
            )
        ) {
            if (icon != null) {
                Icon(imageVector = icon, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(modifier = Modifier.width(6.dp))
            }
            Text(text = text, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
fun RefreshButton(onClick: () -> Unit, enabled: Boolean = true) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        border = BorderStroke(1.dp, CardBorder),
        shape = RoundedCornerShape(10.dp),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp, vertical = 4.dp)
    ) {
        Icon(
            imageVector = Icons.Filled.Refresh,
            contentDescription = "Refresh",
            tint = Mint,
            modifier = Modifier.size(14.dp)
        )
        Spacer(modifier = Modifier.width(4.dp))
        Text(text = "Refresh", style = MaterialTheme.typography.labelSmall, color = Mint)
    }
}

@Composable
fun ProgressRow(label: String, progress: Float, accent: Color = Emerald) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(text = label, style = MaterialTheme.typography.bodySmall, color = TextPrimary)
            Text(
                text = "${(progress.coerceIn(0f, 1f) * 100f).toInt()}%",
                style = MaterialTheme.typography.labelSmall,
                color = accent
            )
        }
        Spacer(modifier = Modifier.height(4.dp))
        LinearProgressIndicator(
            progress = { progress.coerceIn(0f, 1f) },
            modifier = Modifier
                .fillMaxWidth()
                .height(6.dp),
            color = accent,
            trackColor = CardBorder
        )
    }
}

@Composable
fun EmptyState(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = TextSecondary,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 10.dp)
    )
}

@Composable
fun BulletRow(text: String, accent: Color = Mint) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.Top
    ) {
        Text(text = "\u2022", color = accent, style = MaterialTheme.typography.bodyMedium)
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = TextSecondary,
            modifier = Modifier.weight(1f)
        )
    }
}

@Composable
fun OnboardingBanner(
    state: OnboardingState,
    onPickLog: () -> Unit,
    onManualPair: () -> Unit
) {
    BandForgeCard(padding = 16.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "Welcome to BandForge",
                    style = MaterialTheme.typography.titleLarge,
                    color = TextPrimary
                )
                Text(
                    text = "Step ${state.step}/3",
                    style = MaterialTheme.typography.labelMedium,
                    color = Mint
                )
            }
            Text(
                text = "Pair your Mi Band 8 by importing the Mi Fitness export log (.log or .zip) or entering MAC + auth key manually.",
                style = MaterialTheme.typography.bodyMedium,
                color = TextSecondary
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                ActionButton(
                    text = "Pick Log File",
                    onClick = onPickLog,
                    icon = Icons.Filled.FolderOpen,
                    filled = true
                )
                ActionButton(
                    text = "Manual Pair",
                    onClick = onManualPair,
                    icon = Icons.Filled.Settings,
                    filled = false
                )
            }
            if (state.devices.isNotEmpty()) {
                Text(
                    text = "Found ${state.devices.size} device(s): ${state.devices.joinToString(", ") { it.name + " (" + it.macAddress + ")" }}",
                    style = MaterialTheme.typography.bodySmall,
                    color = Mint
                )
            }
            if (state.error.isNotBlank()) {
                Text(
                    text = state.error,
                    style = MaterialTheme.typography.bodySmall,
                    color = Crimson
                )
            }
        }
    }
}

@Composable
fun ConnectionCard(
    status: BandStatus,
    onConnect: () -> Unit,
    onDisconnect: () -> Unit,
    onFind: () -> Unit,
    onVibrate: () -> Unit,
    onReflash: () -> Unit,
    flashProgress: FlashProgress
) {
    BandForgeCard(padding = 16.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier.size(12.dp)
                            .background(
                                if (status.connected) Mint else Crimson,
                                CircleShape
                            )
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Column {
                        Text(
                            text = if (status.connected) "Connected" else "Disconnected",
                            style = MaterialTheme.typography.titleMedium,
                            color = if (status.connected) Mint else Crimson
                        )
                        if (status.deviceName.isNotBlank()) {
                            Text(
                                text = "${status.deviceName} • ${status.address}",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                        }
                    }
                }
                if (flashProgress.active) {
                    LinearProgressIndicator(
                        progress = { flashProgress.progress.coerceIn(0f, 1f) },
                        modifier = Modifier.width(120.dp).height(4.dp),
                        color = Gold,
                        trackColor = CardBorder
                    )
                }
            }
            if (flashProgress.active) {
                Text(
                    text = "${flashProgress.phase.uppercase()} ${flashProgress.percentLabel} - ${flashProgress.message}",
                    style = MaterialTheme.typography.bodySmall,
                    color = Gold
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                if (!status.connected) {
                    ActionButton(
                        text = "Connect",
                        onClick = onConnect,
                        icon = Icons.Filled.Bluetooth,
                        filled = true
                    )
                } else {
                    ActionButton(
                        text = "Disconnect",
                        onClick = onDisconnect,
                        icon = Icons.Filled.BluetoothDisabled,
                        filled = false
                    )
                    ActionButton(
                        text = "Find Band",
                        onClick = onFind,
                        icon = Icons.Filled.Radar,
                        filled = false
                    )
                    ActionButton(
                        text = "Vibrate",
                        onClick = onVibrate,
                        icon = Icons.Filled.Vibration,
                        filled = false
                    )
                }
                ActionButton(
                    text = "Re-Flash BDFOS",
                    onClick = onReflash,
                    icon = Icons.Filled.FlashOn,
                    filled = false
                )
            }
            if (status.connected) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    KeyValueRow("Battery", "${status.batteryPercent}%", Mint)
                    KeyValueRow("RSSI", "${status.rssi} dBm", if (status.rssi > -70) Mint else Gold)
                    KeyValueRow("OS Flashed", if (status.osFlashed) "Yes" else "No", if (status.osFlashed) Mint else Gold)
                    KeyValueRow("Auth", if (status.authenticated) "OK" else "No", if (status.authenticated) Mint else Crimson)
                }
            }
        }
    }
}

@Composable
fun QuickStats(
    battery: Int,
    heartRate: Int,
    steps: Int
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        StatTile(
            label = "Battery",
            value = battery.toString(),
            unit = "%",
            accent = Mint,
            modifier = Modifier.weight(1f)
        )
        StatTile(
            label = "Heart Rate",
            value = if (heartRate > 0) heartRate.toString() else "--",
            unit = "BPM",
            accent = Crimson,
            modifier = Modifier.weight(1f)
        )
        StatTile(
            label = "Steps",
            value = steps.toString(),
            accent = Gold,
            modifier = Modifier.weight(1f)
        )
    }
}

@Composable
fun ShortcutsRow(
    onFaces: () -> Unit,
    onNotify: () -> Unit,
    onAutomate: () -> Unit,
    onSync: () -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        ActionButton(
            text = "Faces & OS",
            onClick = onFaces,
            icon = Icons.Filled.Layers,
            filled = false,
            modifier = Modifier.weight(1f)
        )
        ActionButton(
            text = "Notify & Mail",
            onClick = onNotify,
            icon = Icons.Filled.Mail,
            filled = false,
            modifier = Modifier.weight(1f)
        )
        ActionButton(
            text = "Automate",
            onClick = onAutomate,
            icon = Icons.Filled.AutoAwesome,
            filled = false,
            modifier = Modifier.weight(1f)
        )
        ActionButton(
            text = "Sync & API",
            onClick = onSync,
            icon = Icons.Filled.Sync,
            filled = false,
            modifier = Modifier.weight(1f)
        )
    }
}
