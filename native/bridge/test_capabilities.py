import unittest

from capabilities import assess_focus, detect_capabilities, read_states, target_states


CONSTANTS = {name: name for name in (
    "STATE_FOCUSED", "STATE_ACTIVE", "STATE_ENABLED", "STATE_SENSITIVE", "STATE_SHOWING"
)}


class Registry:
    def getDesktop(self):
        return None


class StateObject:
    def __init__(self, states=None, process=True):
        self.states = states
        self.process = process

    def getState(self):
        if self.states is None:
            raise RuntimeError("unknown")
        return self

    def contains(self, state):
        return state in self.states

    def getProcessId(self):
        return 123 if self.process else None


class CapabilityTest(unittest.TestCase):
    def test_missing_focused_object_api_is_not_an_error_when_states_exist(self):
        registry = Registry()
        provider = StateObject({"STATE_FOCUSED"})
        capabilities = detect_capabilities(registry, provider, CONSTANTS)
        self.assertFalse(capabilities["focusedObjectApi"])
        self.assertTrue(capabilities["stateSets"])
        result = assess_focus(capabilities, [{"id": "w1", "states": {"STATE_FOCUSED", "STATE_ACTIVE", "STATE_SHOWING"}}])
        self.assertEqual(result["status"], "safe")

    def test_missing_state_apis_are_unsupported(self):
        capabilities = detect_capabilities(Registry(), object(), {})
        self.assertFalse(capabilities["stateSets"])
        result = assess_focus(capabilities, [])
        self.assertEqual(result["status"], "unsupported")

    def test_unknown_no_focus_and_safe_focus_are_distinct(self):
        capabilities = detect_capabilities(Registry(), StateObject({}), CONSTANTS)
        self.assertEqual(assess_focus(capabilities, [{"id": "w1", "states": None}])["status"], "unknown")
        self.assertEqual(assess_focus(capabilities, [{"id": "w1", "states": set()}])["status"], "no_focus")
        safe = {"id": "w1", "states": {"STATE_FOCUSED", "STATE_ACTIVE", "STATE_SHOWING"}}
        self.assertEqual(assess_focus(capabilities, [safe])["status"], "safe")

    def test_focus_theft_and_multiple_focus_are_not_safe(self):
        capabilities = detect_capabilities(Registry(), StateObject({}), CONSTANTS)
        windows = [
            {"id": "w1", "states": {"STATE_FOCUSED", "STATE_ACTIVE", "STATE_SHOWING"}},
            {"id": "w2", "states": set()},
        ]
        self.assertEqual(assess_focus(capabilities, windows, "w2")["status"], "no_focus")
        windows[1]["states"] = {"STATE_FOCUSED", "STATE_ACTIVE", "STATE_SHOWING"}
        self.assertEqual(assess_focus(capabilities, windows)["status"], "unknown")

    def test_target_states_come_from_state_sets(self):
        node = StateObject({"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"})
        states = target_states(node, CONSTANTS)
        self.assertTrue(states["visible"])
        self.assertTrue(states["enabled"])
        self.assertTrue(states["sensitive"])
        self.assertEqual(read_states(StateObject(None), CONSTANTS), None)

    def test_process_capability_is_detected_not_assumed(self):
        capabilities = detect_capabilities(Registry(), object(), CONSTANTS)
        self.assertFalse(capabilities["processIdApi"])


if __name__ == "__main__":
    unittest.main()
