import unittest

from at_spi_bridge import Bridge, BridgeFailure
from capabilities import detect_capabilities


CONSTANTS = {name: name for name in (
    "STATE_FOCUSED", "STATE_ACTIVE", "STATE_ENABLED", "STATE_SENSITIVE", "STATE_SHOWING"
)}


class StateSet:
    def __init__(self, states):
        self.states = set(states)

    def contains(self, state):
        return state in self.states


class Text:
    def __init__(self, value):
        self.value = value

    def getText(self, _start, _end):
        return self.value


class Action:
    nActions = 1

    def getActionName(self, _index):
        return "click"

    def doAction(self, _index):
        return True


class Obj:
    def __init__(self, name, role, states=(), pid=123, children=(), text=None):
        self.name = name
        self.role = role
        self.states = set(states)
        self.pid = pid
        self.children = list(children)
        self.text = text

    def getName(self):
        return self.name

    def getRoleName(self):
        return self.role

    def getState(self):
        return StateSet(self.states)

    def getProcessId(self):
        return self.pid

    def getChildCount(self):
        return len(self.children)

    def getChildAtIndex(self, index):
        return self.children[index]

    def queryText(self):
        if self.text is None:
            raise RuntimeError("no text")
        return Text(self.text)

    def getAction(self):
        return Action()


class Registry:
    def getDesktop(self, _screen):
        return None


def fixture():
    text_a = Obj("fixture-document:doc-a:text", "text", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"}, text="alpha\n")
    save_a = Obj("fixture-target:save:doc-a:main", "push button", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"})
    export_a = Obj("fixture-target:export:doc-a:main", "push button", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"})
    password_a = Obj("fixture-target:password:doc-a:secret", "password text", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"})
    window_a = Obj(
        "fixture-window:win-doc-a", "frame",
        {"STATE_FOCUSED", "STATE_ACTIVE", "STATE_SHOWING"},
        children=[text_a, save_a, export_a, password_a],
    )
    text_b = Obj("fixture-document:doc-b:text", "text", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"}, text="beta\n")
    save_b = Obj("fixture-target:save:doc-b:main", "push button", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"})
    export_b = Obj("fixture-target:export:doc-b:main", "push button", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"})
    password_b = Obj("fixture-target:password:doc-b:secret", "password text", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"})
    window_b = Obj("fixture-window:win-doc-b", "frame", set(), children=[text_b, save_b, export_b, password_b])
    app = Obj("fixture", "application", children=[window_a, window_b])
    return app, window_a, window_b, save_a


def bridge_for(app):
    bridge = Bridge.__new__(Bridge)
    bridge.app = app
    bridge.metadata = {
        "app": "desktoppilot-fixture",
        "instance": "p1",
        "pid": 123,
        "processStartedAt": 456,
        "windows": [{"id": "win-doc-a", "document": "doc-a"}, {"id": "win-doc-b", "document": "doc-b"}],
        "documents": [{"id": "doc-a", "window": "win-doc-a", "file": "doc-a.txt"}, {"id": "doc-b", "window": "win-doc-b", "file": "doc-b.txt"}],
    }
    bridge.constants = CONSTANTS
    bridge.activated = set()
    bridge.capabilities = detect_capabilities(Registry(), app, CONSTANTS, Registry())
    bridge.refresh = lambda: None
    return bridge


class BridgeTest(unittest.TestCase):
    def test_state_focus_and_real_identity_are_observed(self):
        app, _window_a, _window_b, _save_a = fixture()
        bridge = bridge_for(app)
        result = bridge.observation_for("save", "doc-a")
        self.assertEqual(result["focus"]["status"], "safe")
        self.assertEqual(result["identity"]["pid"], 123)
        self.assertEqual(result["identity"]["window"], "win-doc-a")
        self.assertEqual(result["identity"]["document"], "doc-a")
        self.assertTrue(result["observation"]["focused"])
        self.assertTrue(result["observation"]["visible"])
        self.assertTrue(result["observation"]["enabled"])
        self.assertFalse(result["observation"]["secret"])

    def test_focus_theft_is_no_focus_not_safe(self):
        app, window_a, window_b, _save_a = fixture()
        window_a.states = set()
        window_b.states = {"STATE_FOCUSED", "STATE_ACTIVE", "STATE_SHOWING"}
        result = bridge_for(app).observation_for("save", "doc-a")
        self.assertEqual(result["focus"]["status"], "no_focus")
        self.assertFalse(result["observation"]["focused"])

    def test_duplicate_target_is_ambiguous(self):
        app, window_a, _window_b, save_a = fixture()
        duplicate = Obj("fixture-target:save:doc-a:duplicate", "push button", save_a.states)
        window_a.children.append(duplicate)
        result = bridge_for(app).observation_for("save", "doc-a")
        self.assertEqual(result["target"]["matches"], 2)
        self.assertEqual(result["observation"]["matches"], 2)
        self.assertIn("ambiguous", result["target"]["id"])

    def test_snapshot_reference_is_bound_and_stale_after_restart(self):
        app, _window_a, _window_b, _save_a = fixture()
        bridge = bridge_for(app)
        observed = bridge.observation_for("save", "doc-a")
        snapshot = bridge.snapshot()
        reference = {
            "id": observed["target"]["id"], "task": "t", "target": "save", "instance": "p1",
            "window": "win-doc-a", "document": "doc-a", "revision": observed["identity"]["revision"],
            "snapshot": snapshot["id"], "secret": False, "pid": 123, "processStartedAt": 456,
            "windowId": "win-doc-a", "documentId": "doc-a", "stable": True,
        }
        _current, reliable, matches = bridge.current_reference(reference)
        self.assertTrue(reliable)
        self.assertEqual(matches, 1)
        bridge.metadata["instance"] = "p2"
        _current, reliable, _matches = bridge.current_reference(reference)
        self.assertFalse(reliable)

    def test_confirmation_actions_are_restricted_and_single_use(self):
        app, _window_a, _window_b, _save_a = fixture()
        yes = Obj("fixture-target:confirm:doc-a:yes", "push button", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"})
        no = Obj("fixture-target:confirm:doc-a:no", "push button", {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"})
        dialog = Obj("fixture-dialog:save-confirm", "dialog", {"STATE_SHOWING", "STATE_ACTIVE", "STATE_FOCUSED"}, children=[yes, no])
        app.children.append(dialog)
        bridge = bridge_for(app)
        self.assertTrue(bridge.activate_dialog({"document": "doc-a", "action": "yes"}))
        with self.assertRaises(BridgeFailure) as repeated:
            bridge.activate_dialog({"document": "doc-a", "action": "yes"})
        self.assertEqual(repeated.exception.code, "DUPLICATE_DISPATCH")
        with self.assertRaises(BridgeFailure) as wrong_document:
            bridge.activate_dialog({"document": "doc-b", "action": "no"})
        self.assertEqual(wrong_document.exception.code, "DIALOG_ACTION_MISSING")

    def test_partial_required_tree_is_incomplete(self):
        app, window_a, _window_b, _save_a = fixture()
        window_a.children = [child for child in window_a.children if child.name != "fixture-target:export:doc-a:main"]
        bridge = bridge_for(app)
        result = bridge.observation_for("save", "doc-a")
        self.assertIsNone(result["observation"])
        self.assertIn("TREE_INCOMPLETE", result["issues"])
        self.assertFalse(bridge.snapshot()["complete"])

    def test_missing_state_api_is_unknown_not_forced(self):
        app, _window_a, _window_b, save_a = fixture()
        save_a.getState = lambda: (_ for _ in ()).throw(RuntimeError("unknown"))
        result = bridge_for(app).observation_for("save", "doc-a")
        self.assertIsNone(result["observation"])
        self.assertIn("STATE_UNKNOWN", result["issues"])
        self.assertIsNone(result["target"]["visible"])


if __name__ == "__main__":
    unittest.main()
