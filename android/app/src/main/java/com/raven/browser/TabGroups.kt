package com.raven.browser

import org.json.JSONObject

/** Couleurs des groupes (mêmes teintes que la version Windows). */
val GROUP_COLORS = linkedMapOf(
    "grey" to 0xFF5F6368.toInt(),
    "blue" to 0xFF1A73E8.toInt(),
    "red" to 0xFFD93025.toInt(),
    "yellow" to 0xFFF9AB00.toInt(),
    "green" to 0xFF1E8E3E.toInt(),
    "pink" to 0xFFD01884.toInt(),
    "purple" to 0xFF9334E6.toInt(),
    "cyan" to 0xFF007B83.toInt(),
    "orange" to 0xFFFA903E.toInt(),
)

data class TabGroup(val id: String, var title: String, var color: String, var collapsed: Boolean = false) {
    val colorInt: Int get() = GROUP_COLORS[color] ?: GROUP_COLORS.getValue("grey")

    fun toJson() = JSONObject().put("id", id).put("title", title).put("color", color).put("collapsed", collapsed)

    companion object {
        fun fromJson(o: JSONObject) = TabGroup(o.getString("id"), o.optString("title"), o.optString("color", "grey"), o.optBoolean("collapsed"))
    }
}

/** Règles d'ordre des onglets groupés : les onglets d'un même groupe restent contigus. */
object GroupOrder {
    /** Position où insérer un onglet qui rejoint [groupId] : juste après le dernier onglet du groupe. */
    fun insertIndex(groupIds: List<String?>, groupId: String): Int {
        val last = groupIds.lastIndexOf(groupId)
        return if (last >= 0) last + 1 else groupIds.size
    }

    /** Première couleur non utilisée par les groupes existants. */
    fun nextColor(used: Collection<String>): String =
        GROUP_COLORS.keys.firstOrNull { it !in used } ?: GROUP_COLORS.keys.elementAt(used.size % GROUP_COLORS.size)

    /**
     * Lignes du sélecteur d'onglets : un en-tête avant le premier onglet de chaque groupe,
     * puis ses onglets (masqués si le groupe est réduit). Retourne des paires (groupe ou null, index d'onglet ou -1).
     */
    fun rows(groupIds: List<String?>, collapsed: (String) -> Boolean): List<Pair<String?, Int>> {
        val out = mutableListOf<Pair<String?, Int>>()
        groupIds.forEachIndexed { i, g ->
            if (g != null && (i == 0 || groupIds[i - 1] != g)) out += g to -1
            if (g == null || !collapsed(g)) out += g to i
        }
        return out
    }
}
