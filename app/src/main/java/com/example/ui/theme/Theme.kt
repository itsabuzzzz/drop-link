package com.example.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.example.model.ThemePreference

@Immutable
data class LiquidGlassColors(
    val isDark: Boolean,
    val backgroundTop: Color,
    val backgroundMid: Color,
    val backgroundBottom: Color,
    val glassSurface: Color,
    val glassSurfaceElevated: Color,
    val glassBorderTop: Color,
    val glassBorderBottom: Color,
    val glassShadow: Color,
    val accent: Color,
    val accentSoft: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val success: Color,
    val successSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    val error: Color,
    val errorSoft: Color
)

private val LightLiquidGlassColors = LiquidGlassColors(
    isDark = false,
    backgroundTop = PearlWhite,
    backgroundMid = IceSilver,
    backgroundBottom = MistBlue,
    glassSurface = Color.White.copy(alpha = 0.74f),
    glassSurfaceElevated = Color.White.copy(alpha = 0.88f),
    glassBorderTop = Color.White.copy(alpha = 0.95f),
    glassBorderBottom = GlassBorderLight.copy(alpha = 0.65f),
    glassShadow = Color(0xFF0B3B8C).copy(alpha = 0.08f),
    accent = ElectricBlue,
    accentSoft = SoftSkyTint,
    textPrimary = ObsidianInk,
    textSecondary = SlateSecondary,
    success = EmeraldVerified,
    successSoft = EmeraldTintLight,
    warning = AmberWaiting,
    warningSoft = AmberTintLight,
    error = CoralError,
    errorSoft = CoralTintLight
)

private val DarkLiquidGlassColors = LiquidGlassColors(
    isDark = true,
    backgroundTop = MidnightVoid,
    backgroundMid = MidnightSurface,
    backgroundBottom = Color(0xFF0D1D35),
    glassSurface = MidnightElevated.copy(alpha = 0.78f),
    glassSurfaceElevated = Color(0xFF21314E).copy(alpha = 0.88f),
    glassBorderTop = Color.White.copy(alpha = 0.16f),
    glassBorderBottom = GlassBorderDark.copy(alpha = 0.45f),
    glassShadow = Color.Black.copy(alpha = 0.35f),
    accent = ElectricBlueDark,
    accentSoft = DeepAzureTint,
    textPrimary = FrostTextPrimary,
    textSecondary = FrostTextSecondary,
    success = EmeraldVerified,
    successSoft = EmeraldTintDark,
    warning = AmberWaiting,
    warningSoft = AmberTintDark,
    error = CoralError,
    errorSoft = CoralTintDark
)

val LocalLiquidGlassColors = staticCompositionLocalOf { LightLiquidGlassColors }

private val DropLinkLightScheme = lightColorScheme(
    primary = ElectricBlue,
    onPrimary = Color.White,
    primaryContainer = SoftSkyTint,
    onPrimaryContainer = DeepCobalt,
    secondary = SlateSecondary,
    onSecondary = Color.White,
    background = PearlWhite,
    onBackground = ObsidianInk,
    surface = Color.White,
    onSurface = ObsidianInk,
    surfaceVariant = IceSilver,
    onSurfaceVariant = SlateSecondary,
    outline = GlassBorderLight,
    error = CoralError,
    onError = Color.White
)

private val DropLinkDarkScheme = darkColorScheme(
    primary = ElectricBlueDark,
    onPrimary = Color.White,
    primaryContainer = DeepAzureTint,
    onPrimaryContainer = Color(0xFFD0E6FF),
    secondary = FrostTextSecondary,
    onSecondary = MidnightVoid,
    background = MidnightVoid,
    onBackground = FrostTextPrimary,
    surface = MidnightSurface,
    onSurface = FrostTextPrimary,
    surfaceVariant = MidnightElevated,
    onSurfaceVariant = FrostTextSecondary,
    outline = GlassBorderDark,
    error = CoralError,
    onError = Color.White
)

val DropLinkShapes = Shapes(
    small = RoundedCornerShape(14.dp),
    medium = RoundedCornerShape(20.dp),
    large = RoundedCornerShape(26.dp),
    extraLarge = RoundedCornerShape(30.dp)
)

fun resolveDarkTheme(
    themePreference: ThemePreference,
    systemInDarkTheme: Boolean
): Boolean = when (themePreference) {
    ThemePreference.SYSTEM -> systemInDarkTheme
    ThemePreference.LIGHT -> false
    ThemePreference.DARK -> true
}

@Composable
fun DropLinkTheme(
    themePreference: ThemePreference = ThemePreference.SYSTEM,
    content: @Composable () -> Unit
) {
    val useDark = resolveDarkTheme(
        themePreference = themePreference,
        systemInDarkTheme = isSystemInDarkTheme()
    )

    val colorScheme = if (useDark) DropLinkDarkScheme else DropLinkLightScheme
    val glassColors = if (useDark) DarkLiquidGlassColors else LightLiquidGlassColors

    CompositionLocalProvider(LocalLiquidGlassColors provides glassColors) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = DropLinkTypography,
            shapes = DropLinkShapes,
            content = content
        )
    }
}
