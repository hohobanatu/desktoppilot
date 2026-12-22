#!/usr/bin/env python3
import hashlib
import json
import os
import sys
import threading
import time

import pyatspi

if os.environ.get("DESKTOP_PILOT_ISOLATED") != "1" or os.environ.get("DESKTOP_PILOT_NO_REAL_DESKTOP") != "1":
    raise SystemExit(1)
if os.environ.get("HOME") != os.environ.get("DESKTOP_PILOT_PRIVATE_HOME"):
    raise SystemExit(1)
if not os.environ.get("DISPLAY") or os.environ.get("DISPLAY") != os.environ.get("DESKTOP_PILOT_PRIVATE_DISPLAY"):
    raise SystemExit(1)
if not os.environ.get("DBUS_SESSION_BUS_ADDRESS") or os.environ.get("DBUS_SESSION_BUS_ADDRESS") != os.environ.get("DESKTOP_PILOT_PRIVATE_DBUS"):
    raise SystemExit(1)
if not os.environ.get("DESKTOP_PILOT_SCRATCH_DIR"):
    raise SystemExit(1)


def text(value, default=""):
    try:
        result = value()
        return result if isinstance(result, str) else default
    except Exception:
        return default


class Bridge:
    def __init__(self):
        self.previous = {}
        self.stable_ids = set()
        self.last_signature = None
        self.revision = 0
        self.running = True
        self.instance = self.read_instance()

    def read_instance(self):
        try:
            with open(os.path.join(os.environ["HOME"], "desktoppilot-instance"), encoding="utf-8") as handle:
                value = handle.read().strip()
            return value if value else "unknown"
        except Exception:
            return "unknown"

    def desktop(self):
        return pyatspi.Registry.getDesktop(0)

    def fixture_app(self):
        try:
            for index in range(self.desktop().childCount):
                app = self.desktop().getChildAtIndex(index)
                name = text(app.getName, "").lower()
                if "desktoppilot" in name or "fixture" in name:
                    return app
        except Exception:
            pass
        return None

    def focused(self):
        try:
            return pyatspi.Registry.getFocusedObject()
        except Exception:
            return None

    def node_id(self, obj, counter):
        try:
            path = obj.getPath()
            if isinstance(path, str) and path:
                digest = hashlib.sha256(path.encode("utf-8")).hexdigest()[:24]
                self.stable_ids.add(digest)
                return digest, True
        except Exception:
            pass
        return "heuristic-" + str(counter), False

    def walk(self, obj, parent, focused, nodes, signatures, counter):
        role = text(obj.getRoleName, "unknown")
        name = text(obj.getName, "")
        identifier, stable = self.node_id(obj, counter)
        counter += 1
        secret = role == "password text" or "password" in name.lower()
        is_focused = focused is not None and obj == focused
        required = role == "push button" and name in ("Save", "Export")
        target = "save" if name == "Save" else "export" if name == "Export" else None
        signature = [identifier, parent, role, target, secret, is_focused, required]
        changed = self.previous.get(identifier) != signature
        nodes.append(
            {
                "id": identifier,
                "parent": parent,
                "role": role,
                "target": target,
                "secret": secret,
                "focused": is_focused,
                "required": required,
                "changed": changed or not stable,
                "removed": False,
            }
        )
        signatures[identifier] = signature
        try:
            count = obj.childCount
        except Exception:
            count = 0
        for index in range(count):
            try:
                child = obj.getChildAtIndex(index)
            except Exception:
                continue
            counter = self.walk(child, identifier, focused, nodes, signatures, counter)
        return counter

    def snapshot(self):
        app = self.fixture_app()
        nodes = []
        signatures = {}
        if app is not None:
            self.walk(app, None, self.focused(), nodes, signatures, 0)
        current_ids = set(signatures)
        for identifier, signature in self.previous.items():
            if identifier not in current_ids:
                nodes.append(
                    {
                        "id": identifier,
                        "parent": None,
                        "role": "unknown",
                        "secret": True,
                        "focused": False,
                        "required": False,
                        "changed": True,
                        "removed": True,
                    }
                )
        signature = json.dumps(
            [[node["id"], node["parent"], node["role"], node.get("target"), node["focused"], node["required"], node["removed"]] for node in nodes],
            separators=(",", ":"),
        )
        if signature != self.last_signature:
            self.revision += 1
            self.last_signature = signature
        snapshot_id = hashlib.sha256((self.instance + signature).encode("utf-8")).hexdigest()[:24]
        self.previous = signatures
        return {"id": snapshot_id, "nodes": nodes, "focused": next((node["id"] for node in nodes if node["focused"]), None), "complete": app is not None}

    def observe(self, target=None):
        snapshot = self.snapshot()
        focused = next((node for node in snapshot["nodes"] if node["focused"]), None)
        required = [
            node for node in snapshot["nodes"]
            if node["required"] and not node["removed"] and (target is None or node.get("target") in (None, target))
        ]
        modal = "unexpected" if any(node["role"] == "dialog" for node in snapshot["nodes"]) else "none"
        return {
            "app": "a",
            "instance": self.instance,
            "window": "w",
            "document": "doc",
            "revision": self.revision,
            "focused": focused is not None,
            "modal": modal,
            "complete": snapshot["complete"],
            "matches": len(required),
            "visible": True,
            "enabled": True,
            "secret": bool(focused and focused["secret"]),
        }

    def resolve(self, reference):
        snapshot = self.snapshot()
        node = next((item for item in snapshot["nodes"] if item["id"] == reference.get("id") and not item["removed"]), None)
        reliable = bool(
            node is not None
            and reference.get("id") in self.stable_ids
            and reference.get("snapshot") == snapshot["id"]
            and reference.get("revision") == self.revision
            and reference.get("instance") == self.instance
        )
        return {"reference": reference, "reliable": reliable, "matches": 1 if reliable else 0}

    def activate(self, reference):
        resolved = self.resolve(reference)
        if not resolved["reliable"]:
            raise ValueError("stale")
        snapshot = self.snapshot()
        node = next(item for item in snapshot["nodes"] if item["id"] == reference.get("id"))
        if not node["required"] or node["secret"]:
            raise ValueError("not actionable")
        app = self.fixture_app()
        if app is None:
            raise ValueError("missing")
        target = self.find_by_id(app, reference.get("id"))
        if target is None:
            raise ValueError("missing")
        target.doAction(0)
        return True

    def find_by_id(self, obj, identifier):
        try:
            path = obj.getPath()
            if isinstance(path, str) and hashlib.sha256(path.encode("utf-8")).hexdigest()[:24] == identifier:
                return obj
        except Exception:
            pass
        try:
            for index in range(obj.childCount):
                found = self.find_by_id(obj.getChildAtIndex(index), identifier)
                if found is not None:
                    return found
        except Exception:
            pass
        return None

    def wait_for(self, reference, deadline):
        end = float(deadline)
        wake = threading.Event()

        def listener(_event):
            wake.set()

        registered = False
        try:
            pyatspi.Registry.addAccessibilityListener(listener)
            registered = True
        except Exception:
            pass
        last_revision = None
        try:
            while True:
                observation = self.observe(reference.get("target"))
                if last_revision is not None and observation["revision"] != last_revision:
                    return observation
                last_revision = observation["revision"]
                if time.time() * 1000 >= end:
                    return observation
                if registered:
                    wake.wait(0.05)
                    wake.clear()
                else:
                    time.sleep(0.05)
        finally:
            if registered:
                try:
                    pyatspi.Registry.removeAccessibilityListener(listener)
                except Exception:
                    pass

    def handle(self, request):
        method = request.get("method")
        params = request.get("params") or {}
        if method == "inspect":
            return self.snapshot()
        if method == "observe":
            return self.observe(params.get("target"))
        if method == "resolve":
            return self.resolve(params.get("reference") or {})
        if method == "activate":
            return self.activate(params.get("reference") or {})
        if method == "waitFor":
            return self.wait_for(params.get("reference") or {}, params.get("deadline") or 0)
        if method == "close":
            self.running = False
            return True
        raise ValueError("unknown method")


def main():
    bridge = Bridge()
    for line in sys.stdin:
        request = {}
        try:
            request = json.loads(line)
            value = bridge.handle(request)
            response = {"id": request.get("id"), "ok": True, "value": value}
        except Exception:
            response = {"id": request.get("id"), "ok": False, "error": "request failed"}
        sys.stdout.write(json.dumps(response, separators=(",", ":")) + "\n")
        sys.stdout.flush()
        if not bridge.running:
            break


if __name__ == "__main__":
    main()
