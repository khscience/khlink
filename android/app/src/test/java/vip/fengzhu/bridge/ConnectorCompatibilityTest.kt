package vip.fengzhu.bridge

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ConnectorCompatibilityTest {
    @Test fun legacyProtocolNeedsPositiveEvidence() {
        val unknown = ConnectorCompatibility()
        assertNull(unknown.withCapabilities(JSONObject()).updateReason("win32"))
        val legacy = JSONObject().put("dangerousOperationsEnabled", false)
        assertNotNull(unknown.withCapabilities(legacy).updateReason("win32"))
        assertNull(unknown.withCapabilities(legacy.put("questionSkip", false)).updateReason("darwin"))
        assertNull(ConnectorCompatibility(version = "0.2.188").updateReason("win32"))
        assertNotNull(ConnectorCompatibility(version = "0.2.187").updateReason("win32"))
        assertNull(connectorPackageVersion(JSONObject().put("connectorVersion", "dev")))
        assertNotNull(unknown.copy(unsupportedAction = "history.image").updateReason(null))
    }
}
