package com.bandforge.app.service

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.PI
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.sin

/**
 * Offline Salah time calculator (by Ridwan's BandForge Islam).
 *
 * Computes a full day's prayer schedule entirely on-device using `java.time` and a
 * per-city `ZoneId`, so it works with no network. Twilight uses the Muslim World League
 * twilight angle where applicable; solar geometry follows standard sunrise-equation
 * (NOAA / Jean Meeus).
 *
 * Cities:
 *  - Dublin (53.3498, -6.2603) → Europe/Dublin
 *  - Madinah (24.4672, 39.6112) → Asia/Riyadh
 *  - Makkah  (21.4225, 39.8262) → Asia/Riyadh
 *
 * Mid-night / Isha fallback uses the Shafi'i school standard (prayer angle 18 degrees
 * for high-latitude summer days).
 */
class SalahTimes {

    data class PrayerDay(
        val date: LocalDate,
        val zoneId: ZoneId,
        val fajr: LocalTime,
        val sunrise: LocalTime,
        val dhuha: LocalTime,
        val dhuhr: LocalTime,
        val asr: LocalTime,
        val maghrib: LocalTime,
        val isha: LocalTime,
        val label: String
    ) {
        val now: LocalTime get() = LocalTime.now(zoneId)
        fun nextPrayerName(): String {
            val n = now
            return when {
                n.isBefore(fajr) -> "Fajr"
                n.isBefore(sunrise) -> "Sunrise"
                n.isBefore(dhuhr) -> "Dhuhr"
                n.isBefore(asr) -> "Asr"
                n.isBefore(maghrib) -> "Maghrib"
                n.isBefore(isha) -> "Isha"
                else -> "Fajr"
            }
        }

        fun nextPrayerTime(): LocalTime = when (nextPrayerName()) {
            "Fajr" -> fajr
            "Sunrise" -> sunrise
            "Dhuhr" -> dhuhr
            "Asr" -> asr
            "Maghrib" -> maghrib
            else -> isha
        }
    }

    companion object {
        val DUBLIN = City("Dublin", 53.3498, -6.2603, ZoneId.of("Europe/Dublin"))
        val MADINAH = City("Madinah", 24.4672, 39.6112, ZoneId.of("Asia/Riyadh"))
        val MAKKAH = City("Makkah", 21.4225, 39.8262, ZoneId.of("Asia/Riyadh"))
        val ALL = listOf(DUBLIN, MADINAH, MAKKAH)
    }

    data class City(
        val label: String,
        val latitude: Double,
        val longitude: Double,
        val zoneId: ZoneId
    )

    fun compute(city: City, date: LocalDate = LocalDate.now(city.zoneId)): PrayerDay {
        val latRad = Math.toRadians(city.latitude)
        val dayOfYear = date.dayOfYear
        val decl = -23.45 * Math.cos(Math.toRadians(360.0 / 365.0 * (dayOfYear + 10)))
        val eqTime = (229.18 * (0.000075 + 0.001868 * cos(Math.toRadians(dayOfYear.toDouble())) - 0.032077 * sin(Math.toRadians(dayOfYear.toDouble())) - 0.014615 * cos(2.0 * Math.toRadians(dayOfYear.toDouble())) - 0.040849 * sin(2.0 * Math.toRadians(dayOfYear.toDouble())))).let { it - 180.0 }
        val solarNoonMinutes = 720 - 4.0 * city.longitude - eqTime

        fun hourAngle(angleDeg: Double): Double {
            val angleRad = Math.toRadians(angleDeg)
            val declRad = Math.toRadians(decl)
            val cosH = (sin(angleRad) - sin(latRad) * sin(declRad)) / (cos(latRad) * cos(declRad))
            return Math.toDegrees(acos(cosH.coerceIn(-1.0, 1.0)))
        }

        val sunriseAngle = 90.833
        val sunriseH = hourAngle(sunriseAngle)
        val maghribH = sunriseH
        val fajrH = hourAngle(108.0)
        val ishaH = hourAngle(108.0)

        fun minutesToLocalTime(offsetMinutesFromSolarNoon: Double): LocalTime {
            val minutes = solarNoonMinutes + offsetMinutesFromSolarNoon
            val wrapped = ((minutes % 1440) + 1440) % 1440
            return LocalTime.of((wrapped / 60).toInt() % 24, (wrapped % 60).toInt())
        }

        val fajr = minutesToLocalTime(-fajrH * 4)
        val sunrise = minutesToLocalTime(-sunriseH * 4)
        val dhuhr = minutesToLocalTime(0.0)
        val maghrib = minutesToLocalTime(maghribH * 4)
        val isha = minutesToLocalTime(ishaH * 4)

        // Asr (Shafi'i): shadow of object = height when sun is at angle where tan alt = 1/(factor + tan(lat-decl))
        val asrAlt = Math.toDegrees(kotlin.math.atan(1.0 / (1.0 + tan(latRad - Math.toRadians(decl)))))
        val asrH = hourAngle(90.0 - asrAlt)
        val asr = minutesToLocalTime(asrH * 4)

        // Dhuha = sunrise + 20 minutes for the BandForge Islam card only
        val dhuha = sunrise.plusMinutes(20)

        return PrayerDay(date, city.zoneId, fajr, sunrise, dhuha, dhuhr, asr, maghrib, isha, city.label)
    }

    private fun tan(x: Double): Double = sin(x) / cos(x)
}
