package com.bandforge.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val BandForgeColorScheme = darkColorScheme(
    primary = Emerald,
    onPrimary = Obsidian,
    primaryContainer = Color(0xFF0E2A22),
    onPrimaryContainer = Mint,
    secondary = Gold,
    onSecondary = Obsidian,
    secondaryContainer = Color(0xFF2A2110),
    onSecondaryContainer = Gold,
    tertiary = Mint,
    onTertiary = Obsidian,
    tertiaryContainer = Color(0xFF0E2A22),
    onTertiaryContainer = Mint,
    background = Obsidian,
    onBackground = TextPrimary,
    surface = CardSurface,
    onSurface = TextPrimary,
    surfaceVariant = DimSurface,
    onSurfaceVariant = TextSecondary,
    surfaceTint = Emerald,
    outline = CardBorder,
    outlineVariant = CardBorder,
    error = Crimson,
    onError = Color.White,
    errorContainer = Color(0xFF3A1515),
    onErrorContainer = Color(0xFFFCA5A5),
    scrim = Color(0xCC000000),
    inverseSurface = TextPrimary,
    inverseOnSurface = Obsidian,
    inversePrimary = Color(0xFF065F46)
)

/** The app is dark-only by design; there is no light variant. */
@Composable
fun BandForgeTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = BandForgeColorScheme,
        typography = BandForgeTypography,
        content = content
    )
}
