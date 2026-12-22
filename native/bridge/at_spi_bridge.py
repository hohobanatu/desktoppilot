#!/usr/bin/env python3
import hashlib
import json
import os
import re
import sys
import threading
import time

from capabilities import assess_focus, detect_capabilities, read_states, target_states

try:
    import pyatspi
except Exception:
    pyatspi = None

IDENTIFIER = re.compile(r"^[A-Za-z0-9_.:-]{1,96}$")
SAFE_CODE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
TARGET_PREFIX = "fixture-target:"
WINDOW_PREFIX = "fixture-window:"
DOCUMENT_PREFIX = "fixture-document:"
SECRET_PREFIX = "fixture-secret:"
DIALOG_PREFIX = "fixture-dialog:"


class BridgeFailure(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code if SAFE_CODE.match(code) else "INTERNAL_ERROR"


def inside(parent, child):
    try:
        parent = os.path.abspath(parent)
        child = os.path.abspath(child)
        return os.path.commonpath([os.path.realpath(parent), os.path.realpath(child)]) == os.path.realpath(parent)
    except (TypeError, ValueError):
        return False


def process_start(pid):
    try:
        with open("/proc/{}/stat".format(pid), "r", encoding="ascii") as handle:
            data = handle.read()
        remainder = data[data.rfind(")") + 2:].split()
        value = int(remainder[19])
        return value if value >= 0 else None
    except (OSError, ValueError, IndexError):
        return None


def identifier(value):
    return isinstance(value, str) and IDENTIFIER.fullmatch(value) is not None


def safe_text(value, maximum=128):
    return isinstance(value, str) and 0 < len(value) <= maximum and "\x00" not in value and "\n" not in value and "\r" not in value


def name_of(obj):
    try:
        value = obj.getName()
        return value if isinstance(value, str) else ""
    except Exception:
        return ""


def role_of(obj):
    try:
        value = obj.getRoleName()
        return value if safe_text(value) else "unknown"
    except Exception:
        return "unknown"


def children_of(obj):
    try:
        count = obj.getChildCount()
        if not isinstance(count, int) or count < 0 or count > 10000:
            return []
        result = []
        for index in range(count):
            child = obj.getChildAtIndex(index)
            if child is not None:
                result.append(child)
        return result
    except Exception:
        return []


def process_id_of(obj):
    for method in ("getProcessId", "getPid", "getProcessID"):
        try:
            value = getattr(obj, method)()
            if isinstance(value, int) and not isinstance(value, bool) and value > 0:
                return value
        except Exception:
            pass
    return None


def walk(root, limit=10000):
    result = []
    seen = set()

    def visit(obj, ancestors):
        if len(result) >= limit or id(obj) in seen:
            return
        seen.add(id(obj))
        result.append((obj, tuple(ancestors)))
        for child in children_of(obj):
            visit(child, ancestors + [obj])

    visit(root, [])
    return result


def parse_window(name):
    if not name.startswith(WINDOW_PREFIX):
        return None
    value = name[len(WINDOW_PREFIX):]
    return value if identifier(value) else None


def parse_document(name):
    if not name.startswith(DOCUMENT_PREFIX):
        return None
    parts = name[len(DOCUMENT_PREFIX):].split(":")
    if len(parts) != 2 or not identifier(parts[0]) or parts[1] != "text":
        return None
    return parts[0]


def parse_target(name):
    if not name.startswith(TARGET_PREFIX):
        return None
    parts = name[len(TARGET_PREFIX):].split(":")
    if len(parts) != 3 or not all(identifier(part) for part in parts):
        return None
    return {"target": parts[0], "document": parts[1], "instance": parts[2], "id": name[len(TARGET_PREFIX):]}


def is_secret_target(record):
    return record["instance"] == "secret" or "password" in record["role"].lower() or record["name"].startswith(SECRET_PREFIX)


def text_revision(obj):
    text_object = None
    try:
        text_object = obj.queryText()
    except Exception:
        pass
    candidates = [text_object, obj] if text_object is not None else [obj]
    for candidate in candidates:
        try:
            value = candidate.getText(0, -1)
        except Exception:
            try:
                value = candidate.getText(0, candidate.getCharacterCount())
            except Exception:
                continue
        if isinstance(value, str):
            digest = hashlib.sha256(value.encode("utf-8")).digest()
            return int.from_bytes(digest[:6], "big")
    return None


class Bridge:
    def __init__(self):
        if pyatspi is None:
            raise BridgeFailure("ATSPI_UNAVAILABLE")
        if os.environ.get("DESKTOP_PILOT_ISOLATED") != "1" or os.environ.get("DESKTOP_PILOT_NO_REAL_DESKTOP") != "1":
            raise BridgeFailure("ISOLATION_REQUIRED")
        self.home = os.environ.get("HOME")
        self.private_home = os.environ.get("DESKTOP_PILOT_PRIVATE_HOME")
        if not self.home or not os.path.isabs(self.home) or self.home != self.private_home or not inside(self.home, self.home):
            raise BridgeFailure("ISOLATION_REQUIRED")
        self.metadata_path = os.environ.get("DESKTOP_PILOT_FIXTURE_METADATA")
        if not self.metadata_path or not inside(self.home, self.metadata_path):
            raise BridgeFailure("FIXTURE_METADATA_MISSING")
        self.metadata = self.load_metadata()
        self.registry = pyatspi.Registry
        self.desktop = self.registry.getDesktop(0)
        self.constants = pyatspi
        provider = getattr(pyatspi, "Accessible", None)
        self.capabilities = detect_capabilities(self.registry, provider, self.constants, self.registry)
        self.app = None
        self.app_error = None
        self.activated = set()

    def load_metadata(self):
        try:
            with open(self.metadata_path, "r", encoding="utf-8") as handle:
                value = json.load(handle)
        except Exception:
            raise BridgeFailure("FIXTURE_METADATA_INVALID")
        if not isinstance(value, dict) or value.get("schema") != "dp-native-fixture@1":
            raise BridgeFailure("FIXTURE_METADATA_INVALID")
        required = ("app", "instance", "pid", "processStartedAt", "scratch", "windows", "documents")
        if any(key not in value for key in required):
            raise BridgeFailure("FIXTURE_METADATA_INVALID")
        if not identifier(value["app"]) or not identifier(value["instance"]):
            raise BridgeFailure("FIXTURE_METADATA_INVALID")
        pid = value["pid"]
        started = value["processStartedAt"]
        if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0 or not isinstance(started, int) or isinstance(started, bool) or started < 0:
            raise BridgeFailure("FIXTURE_METADATA_INVALID")
        if not isinstance(value["scratch"], str) or not inside(self.home, value["scratch"]):
            raise BridgeFailure("FIXTURE_METADATA_INVALID")
        if not isinstance(value["windows"], list) or not isinstance(value["documents"], list):
            raise BridgeFailure("FIXTURE_METADATA_INVALID")
        window_ids = set()
        for window in value["windows"]:
            if not isinstance(window, dict) or not identifier(window.get("id")) or not identifier(window.get("document")) or window["id"] in window_ids:
                raise BridgeFailure("FIXTURE_METADATA_INVALID")
            window_ids.add(window["id"])
        document_ids = set()
        for document in value["documents"]:
            if not isinstance(document, dict) or not identifier(document.get("id")) or not identifier(document.get("window")) or not identifier(document.get("file")):
                raise BridgeFailure("FIXTURE_METADATA_INVALID")
            if document["window"] not in window_ids or document["id"] in document_ids or os.path.basename(document["file"]) != document["file"]:
                raise BridgeFailure("FIXTURE_METADATA_INVALID")
            document_ids.add(document["id"])
        for key, env_name in (("instance", "DESKTOP_PILOT_FIXTURE_INSTANCE"), ("pid", "DESKTOP_PILOT_FIXTURE_PID"), ("processStartedAt", "DESKTOP_PILOT_FIXTURE_STARTED_AT")):
            expected = os.environ.get(env_name)
            if expected is not None:
                try:
                    expected_value = int(expected) if key != "instance" else expected
                except ValueError:
                    raise BridgeFailure("FIXTURE_IDENTITY_MISMATCH")
                if value[key] != expected_value:
                    raise BridgeFailure("FIXTURE_IDENTITY_MISMATCH")
        if process_start(pid) != started:
            raise BridgeFailure("FIXTURE_IDENTITY_MISMATCH")
        return value

    def refresh(self):
        self.app = None
        self.app_error = None
        if not self.capabilities.get("processIdApi"):
            self.app_error = "PID_UNSUPPORTED"
        try:
            apps = children_of(self.desktop)
        except Exception:
            self.app_error = "IDENTITY_UNKNOWN"
            return
        for app in apps:
            try:
                if process_id_of(app) != self.metadata["pid"]:
                    continue
                if process_start(self.metadata["pid"]) != self.metadata["processStartedAt"]:
                    self.app_error = "FIXTURE_IDENTITY_MISMATCH"
                    return
                self.app = app
                self.capabilities = detect_capabilities(self.registry, app, self.constants, self.registry)
                self.app_error = None
                return
            except Exception:
                continue
        if self.app_error is None:
            self.app_error = "IDENTITY_UNKNOWN"

    def records(self):
        if self.app is None:
            return [], [], [], []
        entries = walk(self.app)
        windows = []
        documents = []
        targets = []
        window_by_object = {}
        metadata_windows = {item["id"] for item in self.metadata["windows"]}
        for obj, ancestors in entries:
            name = name_of(obj)
            window_id = parse_window(name)
            dialog = name.startswith(DIALOG_PREFIX)
            if dialog:
                window_id = "dialog-" + hashlib.sha256(name.encode("utf-8")).hexdigest()[:16]
            if window_id is not None and (dialog or window_id in metadata_windows):
                record = {"obj": obj, "id": window_id, "name": name, "role": role_of(obj), "ancestors": ancestors, "dialog": dialog}
                windows.append(record)
                window_by_object[id(obj)] = record
        for obj, ancestors in entries:
            nearest = None
            for ancestor in reversed(ancestors):
                record = window_by_object.get(id(ancestor))
                if record is not None:
                    nearest = record
                    break
            name = name_of(obj)
            document_id = parse_document(name)
            if document_id is not None and nearest is not None:
                documents.append({"obj": obj, "id": document_id, "window": nearest["id"], "name": name, "role": role_of(obj), "ancestors": ancestors})
            target = parse_target(name)
            if target is not None and nearest is not None:
                record = {
                    "obj": obj,
                    "id": target["id"],
                    "target": target["target"],
                    "document": target["document"],
                    "instance": target["instance"],
                    "window": nearest["id"],
                    "name": name,
                    "role": role_of(obj),
                    "ancestors": ancestors,
                }
                record["secret"] = is_secret_target(record)
                targets.append(record)
        return windows, documents, targets, entries

    def tree_complete(self, windows, documents, targets):
        visible_windows = [item for item in windows if not item.get("dialog")]
        for expected in self.metadata["documents"]:
            window_id = expected["window"]
            document_id = expected["id"]
            if not any(item["id"] == window_id for item in visible_windows):
                return False
            if not any(item["window"] == window_id and item["id"] == document_id for item in documents):
                return False
            for target in ("save", "export", "password"):
                if not any(
                    item["window"] == window_id and item["document"] == document_id and item["target"] == target
                    for item in targets
                ):
                    return False
        return True

    def state(self, obj):
        return read_states(obj, self.constants)

    def state_fields(self, obj):
        states = self.state(obj)
        if states is None:
            return None, None, None, None, None
        fields = target_states(obj, self.constants)
        return fields["visible"], fields["enabled"], fields["sensitive"], fields["showing"], sorted(states)

    def selected_context(self, windows, documents, targets, target_param, document_param):
        if document_param is not None and not identifier(document_param):
            raise BridgeFailure("INVALID_PARAM")
        if target_param is not None and not identifier(target_param):
            raise BridgeFailure("INVALID_PARAM")
        if document_param is not None:
            matching = [item for item in documents if item["id"] == document_param]
            window_ids = {item["window"] for item in matching}
            if len(window_ids) != 1:
                return None, None, [], "DOCUMENT_MISSING"
            window_id = next(iter(window_ids))
        else:
            focused = [item for item in windows if self.state(item["obj"]) is not None and "STATE_FOCUSED" in self.state(item["obj"])]
            if len(focused) == 1:
                window_id = focused[0]["id"]
            elif len(windows) == 1:
                window_id = windows[0]["id"]
            else:
                return None, None, [], "DOCUMENT_AMBIGUOUS"
        matching_windows = [item for item in windows if item["id"] == window_id]
        matching_documents = [item for item in documents if item["window"] == window_id]
        if len(matching_windows) != 1 or not matching_documents:
            return None, None, [], "IDENTITY_UNKNOWN"
        window = matching_windows[0]
        document_ids = {item["id"] for item in matching_documents}
        if len(document_ids) != 1:
            return None, None, [], "DOCUMENT_AMBIGUOUS"
        document = next(iter(document_ids))
        if document_param is not None and document != document_param:
            return None, None, [], "DOCUMENT_MISSING"
        candidates = [item for item in targets if item["window"] == window_id and item["document"] == document]
        if target_param is not None:
            candidates = [item for item in candidates if item["target"] == target_param]
        elif len(candidates) != 1:
            return window, document, [], "TARGET_AMBIGUOUS" if candidates else "TARGET_MISSING"
        return window, document, candidates, None

    def focus_for(self, windows, selected_window):
        values = [{"id": item["id"], "states": self.state(item["obj"])} for item in windows]
        target_id = selected_window["id"] if selected_window is not None else None
        return assess_focus(self.capabilities, values, target_id)

    def identity_for(self, window, document, documents):
        if window is None or document is None:
            return None
        revision = None
        for item in documents:
            if item["window"] == window["id"] and item["id"] == document:
                revision = text_revision(item["obj"])
                break
        if revision is None:
            return None
        return {
            "app": self.metadata["app"],
            "instance": self.metadata["instance"],
            "pid": self.metadata["pid"],
            "processStartedAt": self.metadata["processStartedAt"],
            "window": window["id"],
            "windowId": window["id"],
            "document": document,
            "documentId": document,
            "revision": revision,
        }

    def observation_for(self, target_param, document_param):
        self.refresh()
        windows, documents, targets, _entries = self.records()
        if self.app is None:
            focus = assess_focus(self.capabilities, [], None)
            issue = self.app_error or "IDENTITY_UNKNOWN"
            return self.native_result(None, focus, None, None, [issue])
        window, document, candidates, context_issue = self.selected_context(windows, documents, targets, target_param, document_param)
        focus = self.focus_for(windows, window)
        if context_issue is not None and context_issue not in ("TARGET_MISSING", "TARGET_AMBIGUOUS"):
            return self.native_result(None, focus, None, None, [context_issue])
        identity = self.identity_for(window, document, documents)
        if identity is None:
            return self.native_result(None, focus, None, None, [context_issue or "IDENTITY_UNKNOWN"])
        if target_param is None and candidates:
            target_param = candidates[0]["target"]
        if target_param is None:
            return self.native_result(None, focus, identity, None, [context_issue or "TARGET_MISSING"])
        matches = len(candidates)
        if matches == 1:
            selected = candidates[0]
            visible, enabled, sensitive, showing, states = self.state_fields(selected["obj"])
            target = {
                "id": "target:" + selected["id"],
                "visible": visible,
                "enabled": enabled,
                "sensitive": sensitive,
                "showing": showing,
                "secret": selected["secret"],
                "matches": 1,
            }
        else:
            selected = None
            target = {
                "id": "target:{}:{}:{}".format(target_param, document, "ambiguous" if matches > 1 else "missing"),
                "visible": None,
                "enabled": None,
                "sensitive": None,
                "showing": None,
                "secret": False,
                "matches": matches,
            }
        issues = []
        if matches == 1 and not self.tree_complete(windows, documents, targets):
            issues.append("TREE_INCOMPLETE")
        if matches == 1 and (target["visible"] is None or target["enabled"] is None or target["sensitive"] is None or target["showing"] is None):
            issues.append("STATE_UNKNOWN")
        modal = "none"
        for item in windows:
            if not item.get("dialog") and "dialog" not in item["role"].lower():
                continue
            states = self.state(item["obj"]) or set()
            if "STATE_SHOWING" not in states:
                continue
            if name_of(item["obj"]).startswith(DIALOG_PREFIX + "save-confirm") and target_param == "save":
                modal = "expected"
            else:
                modal = "unexpected"
        if focus["status"] in ("unknown", "unsupported"):
            return self.native_result(None, focus, identity, target, issues)
        if matches == 1 and issues:
            return self.native_result(None, focus, identity, target, issues)
        observation = {
            "app": identity["app"],
            "instance": identity["instance"],
            "window": identity["window"],
            "document": identity["document"],
            "revision": identity["revision"],
            "focused": focus["status"] == "safe",
            "modal": modal,
            "complete": True,
            "matches": matches,
            "visible": target["visible"] if matches == 1 else False,
            "enabled": target["enabled"] if matches == 1 else False,
            "secret": target["secret"],
        }
        return self.native_result(observation, focus, identity, target, issues)

    def native_result(self, observation, focus, identity, target, issues):
        issues = list(dict.fromkeys(issues))
        if observation is None and not issues:
            detail = focus.get("detail", "OBSERVATION_UNKNOWN")
            issues.append(detail if SAFE_CODE.fullmatch(detail) else "OBSERVATION_UNKNOWN")
        return {
            "observation": observation,
            "focus": focus,
            "identity": identity,
            "target": target,
            "capabilities": {key: bool(self.capabilities.get(key)) for key in (
                "desktop", "focusedObjectApi", "processIdApi", "stateSets", "stateConstants", "eventListeners"
            )},
            "issues": list(dict.fromkeys(issues)),
        }

    def snapshot(self):
        self.refresh()
        if self.app is None:
            return {"id": "snapshot-empty", "nodes": [], "focused": None, "complete": False}
        windows, documents, targets, _entries = self.records()
        nodes = []
        ids = set()
        complete = self.tree_complete(windows, documents, targets)
        focused_id = None
        records = []
        for item in windows:
            records.append((item, "window", None, None, False))
        for item in documents:
            records.append((item, "document", None, item["id"], False))
        for item in targets:
            records.append((item, "target", item["target"], item["document"], item["secret"]))
        for item, kind, target, document, secret in records:
            if kind == "window":
                node_id = "window:" + item["id"]
                parent = "app:" + str(self.metadata["pid"])
                window_id = item["id"]
            elif kind == "document":
                node_id = "document:" + item["id"] + ":text"
                parent = "window:" + item["window"]
                window_id = item["window"]
            else:
                node_id = "target:" + item["id"]
                parent = "window:" + item["window"]
                window_id = item["window"]
            if node_id in ids:
                complete = False
                continue
            ids.add(node_id)
            visible, enabled, sensitive, showing, states = self.state_fields(item["obj"])
            if states is None:
                complete = False
            node = {
                "id": node_id,
                "parent": parent,
                "role": item["role"],
                "secret": bool(secret),
                "focused": bool(states and "STATE_FOCUSED" in states),
                "required": kind == "target",
                "changed": False,
                "removed": False,
                "stable": True,
                "windowId": window_id,
                "processId": self.metadata["pid"],
                "processStartedAt": self.metadata["processStartedAt"],
                "visible": visible,
                "enabled": enabled,
                "sensitive": sensitive,
                "showing": showing,
            }
            if target is not None:
                node["target"] = target
            if document is not None:
                node["documentId"] = document
            if states is not None:
                node["states"] = states
                if "STATE_FOCUSED" in states:
                    focused_id = node_id
            nodes.append(node)
        nodes.sort(key=lambda node: node["id"])
        digest = hashlib.sha256(json.dumps(nodes, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
        return {"id": "snapshot-" + digest[:32], "nodes": nodes, "focused": focused_id, "complete": complete}

    def current_reference(self, reference):
        if not isinstance(reference, dict):
            raise BridgeFailure("INVALID_REFERENCE")
        required = ("id", "task", "instance", "window", "document", "revision", "snapshot", "secret")
        if any(key not in reference for key in required):
            raise BridgeFailure("INVALID_REFERENCE")
        if not identifier(reference["id"]) or not identifier(reference["task"]) or not identifier(reference["instance"]):
            raise BridgeFailure("INVALID_REFERENCE")
        if not identifier(reference["window"]) or not identifier(reference["document"]) or not identifier(reference["snapshot"]):
            raise BridgeFailure("INVALID_REFERENCE")
        if not isinstance(reference["revision"], int) or isinstance(reference["revision"], bool) or reference["revision"] < 0 or not isinstance(reference["secret"], bool):
            raise BridgeFailure("INVALID_REFERENCE")
        self.refresh()
        if self.app is None or reference["instance"] != self.metadata["instance"]:
            return reference, False, 0
        if reference.get("pid") != self.metadata["pid"] or reference.get("processStartedAt") != self.metadata["processStartedAt"]:
            return reference, False, 0
        if reference.get("stable") is not True or reference.get("windowId") != reference["window"] or reference.get("documentId") != reference["document"]:
            return reference, False, 0
        current = self.snapshot()
        if current["id"] != reference["snapshot"] or not current["complete"]:
            return reference, False, 0
        matches = [node for node in current["nodes"] if node["id"] == reference["id"] and not node["removed"]]
        if len(matches) != 1:
            return reference, False, len(matches)
        node = matches[0]
        if node.get("target") != reference.get("target") or node.get("windowId") != reference["window"] or node.get("documentId") != reference["document"]:
            return reference, False, 0
        if node["secret"] != reference["secret"] or node.get("processId") != self.metadata["pid"] or node.get("processStartedAt") != self.metadata["processStartedAt"]:
            return reference, False, 0
        windows, documents, _targets, _entries = self.records()
        matching_windows = [item for item in windows if item["id"] == reference["window"]]
        if len(matching_windows) != 1:
            return reference, False, 0
        identity = self.identity_for(matching_windows[0], reference["document"], documents)
        if identity is None or identity["revision"] != reference["revision"]:
            return reference, False, 0
        return reference, True, 1

    def resolve(self, params):
        reference, reliable, matches = self.current_reference(params.get("reference"))
        return {"reference": reference, "reliable": reliable, "matches": matches}

    def activate(self, params):
        reference = params.get("reference")
        current, reliable, matches = self.current_reference(reference)
        if not reliable or matches != 1:
            raise BridgeFailure("STALE_REFERENCE")
        observation = self.observation_for(reference.get("target"), reference["document"])
        if observation["focus"]["status"] != "safe" or observation["observation"] is None or not observation["observation"]["focused"]:
            raise BridgeFailure("FOCUS_NOT_SAFE")
        if observation["target"] is None or observation["target"]["matches"] != 1:
            raise BridgeFailure("TARGET_NOT_UNIQUE")
        if observation["target"]["enabled"] is not True or observation["target"]["showing"] is not True:
            raise BridgeFailure("TARGET_UNAVAILABLE")
        key = (reference["instance"], reference["id"], reference["task"])
        if key in self.activated:
            raise BridgeFailure("DUPLICATE_DISPATCH")
        entries = walk(self.app)
        selected = None
        for obj, _ancestors in entries:
            parsed = parse_target(name_of(obj))
            if parsed is not None and "target:" + parsed["id"] == reference["id"]:
                selected = obj
                break
        if selected is None:
            raise BridgeFailure("STALE_REFERENCE")
        try:
            action = selected.getAction()
            names = [action.getActionName(index) for index in range(action.nActions)]
        except Exception:
            raise BridgeFailure("ACTION_UNSUPPORTED")
        preferred = [index for index, name in enumerate(names) if name in ("click", "press", "activate")]
        if len(preferred) != 1:
            raise BridgeFailure("ACTION_AMBIGUOUS")
        try:
            result = action.doAction(preferred[0])
        except Exception:
            raise BridgeFailure("ACTION_FAILED")
        if result is False:
            raise BridgeFailure("ACTION_FAILED")
        self.activated.add(key)
        return True

    def activate_dialog(self, params):
        document = params.get("document")
        action_name = params.get("action")
        if not identifier(document) or action_name not in ("yes", "no"):
            raise BridgeFailure("INVALID_PARAM")
        self.refresh()
        windows, _documents, targets, _entries = self.records()
        dialogs = [
            item for item in windows
            if item.get("dialog") and name_of(item["obj"]) == DIALOG_PREFIX + "save-confirm"
        ]
        if len(dialogs) != 1:
            raise BridgeFailure("DIALOG_NOT_READY")
        dialog = dialogs[0]
        states = self.state(dialog["obj"])
        if states is None:
            raise BridgeFailure("DIALOG_ACTION_UNKNOWN")
        if "STATE_SHOWING" not in states:
            raise BridgeFailure("DIALOG_NOT_READY")
        candidates = [
            item for item in targets
            if item["window"] == dialog["id"] and item["document"] == document
            and item["target"] == "confirm" and item["instance"] == action_name
        ]
        if len(candidates) != 1:
            raise BridgeFailure("DIALOG_ACTION_MISSING")
        selected = candidates[0]
        selected_states = self.state(selected["obj"])
        if selected_states is None:
            raise BridgeFailure("DIALOG_ACTION_UNKNOWN")
        if not {"STATE_SHOWING", "STATE_ENABLED", "STATE_SENSITIVE"}.issubset(selected_states):
            raise BridgeFailure("DIALOG_ACTION_UNAVAILABLE")
        if "STATE_ACTIVE" not in states or not ({"STATE_FOCUSED"} & (states | selected_states)):
            raise BridgeFailure("FOCUS_NOT_SAFE")
        key = (self.metadata["instance"], dialog["id"], action_name)
        if key in self.activated:
            raise BridgeFailure("DUPLICATE_DISPATCH")
        try:
            action = selected["obj"].getAction()
            names = [action.getActionName(index) for index in range(action.nActions)]
            indices = [index for index, name in enumerate(names) if name in ("click", "press", "activate")]
            if len(indices) != 1:
                raise BridgeFailure("ACTION_AMBIGUOUS")
            if action.doAction(indices[0]) is False:
                raise BridgeFailure("ACTION_FAILED")
        except BridgeFailure:
            raise
        except Exception:
            raise BridgeFailure("ACTION_UNSUPPORTED")
        self.activated.add(key)
        return True

    def focus_window(self, params):
        window_id = params.get("windowId")
        if not identifier(window_id):
            raise BridgeFailure("INVALID_PARAM")
        self.refresh()
        windows, _documents, _targets, _entries = self.records()
        matching = [item for item in windows if item["id"] == window_id]
        if len(matching) != 1:
            raise BridgeFailure("WINDOW_NOT_FOUND")
        obj = matching[0]["obj"]
        try:
            action = obj.getAction()
            names = [action.getActionName(index) for index in range(action.nActions)]
            indices = [index for index, name in enumerate(names) if name in ("grab focus", "grabFocus", "activate", "click")]
            if len(indices) == 1:
                if action.doAction(indices[0]) is False:
                    raise BridgeFailure("FOCUS_ACTION_FAILED")
                return True
        except BridgeFailure:
            raise
        except Exception:
            pass
        try:
            component = obj.queryComponent()
            component.grabFocus()
            return True
        except Exception:
            raise BridgeFailure("FOCUS_ACTION_UNSUPPORTED")

    def wait_for(self, params):
        reference = params.get("reference")
        _current, reliable, _matches = self.current_reference(reference)
        if not reliable:
            return self.observation_for(reference.get("target"), reference.get("document"))
        deadline = params.get("deadline")
        if not isinstance(deadline, (int, float)) or isinstance(deadline, bool):
            raise BridgeFailure("INVALID_PARAM")
        remaining = max(0.0, (deadline - time.time() * 1000) / 1000)
        event = threading.Event()
        listener = None
        if self.capabilities.get("eventListeners"):
            try:
                listener = lambda _event: event.set()
                self.registry.addListener(listener)
            except Exception:
                listener = None
        try:
            while True:
                result = self.observation_for(reference.get("target"), reference.get("document"))
                if result["observation"] is not None or remaining <= 0:
                    return result
                if listener is not None:
                    event.wait(min(0.1, remaining))
                    event.clear()
                else:
                    event.wait(min(0.05, remaining))
                remaining = max(0.0, (deadline - time.time() * 1000) / 1000)
        finally:
            if listener is not None:
                try:
                    self.registry.removeListener(listener)
                except Exception:
                    pass

    def handle(self, method, params):
        if not isinstance(params, dict):
            raise BridgeFailure("INVALID_PARAM")
        if method == "inspect":
            return self.snapshot()
        if method == "observe":
            return self.observation_for(params.get("target"), params.get("document"))
        if method == "resolve":
            return self.resolve(params)
        if method == "activate":
            return self.activate(params)
        if method == "waitFor":
            return self.wait_for(params)
        if method == "focusWindow":
            return self.focus_window(params)
        if method == "activateDialog":
            return self.activate_dialog(params)
        if method == "close":
            return True
        raise BridgeFailure("UNKNOWN_METHOD")


def main():
    try:
        bridge = Bridge()
    except BridgeFailure as failure:
        bridge = None
        initial_error = failure.code
    except Exception:
        bridge = None
        initial_error = "INTERNAL_ERROR"
    else:
        initial_error = None
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            if not isinstance(request, dict) or not isinstance(request.get("id"), int) or isinstance(request.get("id"), bool) or request["id"] <= 0:
                raise BridgeFailure("INVALID_PARAM")
            request_id = request["id"]
            if initial_error is not None:
                raise BridgeFailure(initial_error)
            value = bridge.handle(request.get("method"), request.get("params"))
            response = {"id": request_id, "ok": True, "value": value}
        except BridgeFailure as failure:
            response = {"id": request.get("id") if isinstance(request, dict) else None, "ok": False, "error": failure.code}
        except Exception:
            response = {"id": request.get("id") if isinstance(request, dict) else None, "ok": False, "error": "INTERNAL_ERROR"}
        sys.stdout.write(json.dumps(response, separators=(",", ":")) + "\n")
        sys.stdout.flush()
        if isinstance(request, dict) and request.get("method") == "close":
            break


if __name__ == "__main__":
    main()
