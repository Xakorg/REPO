package com.bandforge.app.ui

import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.ui.components.AccentPill
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.KeyValueRow
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.components.Sparkline
import com.bandforge.app.ui.components.StatTile
import com.bandforge.app.ui.theme.CardBorder
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Gold
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import java.util.Locale

/**
 * Activity shows only what the band has actually streamed: steps, heart-rate
 * samples and the zone thresholds the phone configured. Distance and energy are
 * derived from the step count and labelled as estimates; sleep and SpO2 stay off
 * this page until the health sync protocol lands and returns real values.
 */
@Composable
fun ActivityScreen(repository: DefaultBandForgeRepository) {
    val heartRate by repository.heartRate.collectAsState()
    val steps by repository.steps.collectAsState()
    val status by repository.bandStatus.collectAsState()
    val settings by repository.settings.collectAsState()

    val currentSteps = steps.lastOrNull()?.value ?: 0
    val goal = STEPS_GOAL
    val hrValues = heartRate.map { it.value }.filter { it > 0 }
    val currentHr = hrValues.lastOrNull() ?: 0
    val peakHr = hrValues.maxOrNull() ?: 0
    val avgHr = if (hrValues.isEmpty()) 0 else hrValues.average().toInt()
    val lastSampleMs = (heartRate.lastOrNull()?.timestampMs ?: 0L)
        .coerceAtLeast(steps.lastOrNull()?.timestampMs ?: 0L)
    val distanceKm = currentSteps * 0.0007
    val kcal = (currentSteps * 0.04).toInt()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp)
    ) {
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        SectionHeader(
                            title = "Activity",
                            subtitle = if (lastSampleMs > 0L) {
                                "Last sample " + relativeTime(lastSampleMs)
                            } else {
                                "Waiting for the first sample from the band"
                            }
                        )
                    }
                    if (status.connected) AccentPill(text = "LIVE", color = Mint)
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                StepsRing(steps = currentSteps, goal = goal)
                Spacer(modifier = Modifier.size(16.dp))
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    ActivityMetric("Moves", "${kcal}", "kcal est.")
                    ActivityMetric(
                        "Distance",
                        String.format(Locale.US, "%.2f", distanceKm),
                        "km est."
                    )
                    ActivityMetric(
                        "Goal",
                        "${(currentSteps * 100 / goal).coerceIn(0, 999)}%",
                        "of ${String.format(Locale.US, "%,d", goal)}"
                    )
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        SectionHeader(
                            title = "Heart rate",
                            subtitle = if (hrValues.isEmpty()) {
                                "No samples yet - keep the band connected"
                            } else {
                                "${hrValues.size} samples this session"
                            }
                        )
                    }
                    if (currentHr > 0) AccentPill(text = "$currentHr bpm", color = Emerald)
                }
                Sparkline(
                    values = hrValues.takeLast(SAMPLE_WINDOW).map { it.toFloat() },
                    modifier = Modifier.fillMaxWidth().height(72.dp),
                    lineColor = Mint
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StatTile(
                        label = "Peak",
                        value = if (peakHr > 0) "$peakHr" else "--",
                        modifier = Modifier.weight(1f),
                        unit = "bpm",
                        accent = Gold
                    )
                    StatTile(
                        label = "Average",
                        value = if (avgHr > 0) "$avgHr" else "--",
                        modifier = Modifier.weight(1f),
                        unit = "bpm",
                        accent = Mint
                    )
                    StatTile(
                        label = "Resting",
                        value = "${settings.restingHr}",
                        modifier = Modifier.weight(1f),
                        unit = "bpm",
                        accent = Emerald
                    )
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                SectionHeader(
                    title = "Today",
                    subtitle = "Streamed live over the MiWear link"
                )
                KeyValueRow("Steps", String.format(Locale.US, "%,d", currentSteps))
                KeyValueRow("Cadence estimate", if (currentSteps > 0) "~${(currentSteps / 8).coerceAtLeast(1)} steps/min while moving" else "No movement yet")
                KeyValueRow("HR zone alert", if (settings.hrZoneAlert > 0) "Buzz above ${settings.hrZoneAlert} bpm" else "Off")
                KeyValueRow("Band link", if (status.connected) "Connected • ${status.rssi} dBm" else "Disconnected")
                Text(
                    text = "Sleep, SpO2 and stress are not shown here yet: the current link only streams HR, steps, battery and gestures, and inventing those numbers would be worse than leaving them out.",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )
            }
        }
    }
}

@Composable
private fun StepsRing(steps: Int, goal: Int) {
    val progress = (steps.toFloat() / goal.toFloat()).coerceIn(0f, 1f)
    Box(modifier = Modifier.size(132.dp), contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val stroke = 11.dp.toPx()
            val inset = stroke / 2f
            val arcSize = Size(size.width - stroke, size.height - stroke)
            drawArc(
                color = CardBorder,
                startAngle = -90f,
                sweepAngle = 360f,
                useCenter = false,
                topLeft = Offset(inset, inset),
                size = arcSize,
                style = Stroke(width = stroke, cap = StrokeCap.Round)
            )
            drawArc(
                color = Emerald,
                startAngle = -90f,
                sweepAngle = 360f * progress,
                useCenter = false,
                topLeft = Offset(inset, inset),
                size = arcSize,
                style = Stroke(width = stroke, cap = StrokeCap.Round)
            )
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = String.format(Locale.US, "%,d", steps),
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurface,
                textAlign = TextAlign.Center
            )
            Text(
                text = "STEPS",
                style = MaterialTheme.typography.labelSmall,
                color = TextSecondary
            )
        }
    }
}

@Composable
private fun ActivityMetric(label: String, value: String, unit: String) {
    Column {
        Text(text = label, style = MaterialTheme.typography.labelSmall, color = TextSecondary)
        Row(verticalAlignment = Alignment.Bottom) {
            Text(
                text = value,
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurface
            )
            Text(
                text = " $unit",
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )
        }
    }
}

private fun relativeTime(atMs: Long): String {
    val delta = (System.currentTimeMillis() - atMs).coerceAtLeast(0L)
    return when {
        delta < 60_000L -> "just now"
        delta < 3_600_000L -> "${delta / 60_000L}m ago"
        delta < 86_400_000L -> "${delta / 3_600_000L}h ago"
        else -> "${delta / 86_400_000L}d ago"
    }
}

private const val STEPS_GOAL = 10_000
private const val SAMPLE_WINDOW = 120
