package com.raven.browser

import org.junit.Assert.assertEquals
import org.junit.Test

class TabGroupsTest {
    @Test fun insertsAfterLastTabOfGroup() {
        val ids = listOf("a", "a", null, "b", null)
        assertEquals(2, GroupOrder.insertIndex(ids, "a"))
        assertEquals(4, GroupOrder.insertIndex(ids, "b"))
        assertEquals(5, GroupOrder.insertIndex(ids, "nouveau"))
    }

    @Test fun picksUnusedColor() {
        assertEquals("grey", GroupOrder.nextColor(emptyList()))
        assertEquals("red", GroupOrder.nextColor(listOf("grey", "blue")))
        assertEquals("grey", GroupOrder.nextColor(GROUP_COLORS.keys.toList()))
    }

    @Test fun buildsSwitcherRowsWithHeadersAndCollapsedGroups() {
        val ids = listOf("a", "a", null, "b")
        val open = GroupOrder.rows(ids) { false }
        assertEquals(listOf("a" to -1, "a" to 0, "a" to 1, null to 2, "b" to -1, "b" to 3), open)
        val collapsed = GroupOrder.rows(ids) { it == "a" }
        assertEquals(listOf("a" to -1, null to 2, "b" to -1, "b" to 3), collapsed)
    }

    @Test fun groupRoundTripsThroughJson() {
        val g = TabGroup("id1", "Travail", "green", collapsed = true)
        assertEquals(g, TabGroup.fromJson(org.json.JSONObject(g.toJson().toString())))
    }
}
