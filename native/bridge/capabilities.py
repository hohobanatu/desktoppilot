STATE_NAMES = (
    "STATE_FOCUSED",
    "STATE_ACTIVE",
    "STATE_ENABLED",
    "STATE_SENSITIVE",
    "STATE_SHOWING",
)


def _callable(obj, name):
    return callable(getattr(obj, name, None))


def _constant(constants, name):
    if constants is None:
        return None
    if isinstance(constants, dict):
        return constants.get(name)
    return getattr(constants, name, None)


def detect_capabilities(registry, state_provider=None, state_constants=None, event_registry=None):
    events = event_registry if event_registry is not None else registry
    return {
        "desktop": _callable(registry, "getDesktop"),
        "focusedObjectApi": _callable(registry, "getFocusedObject"),
        "processIdApi": any(_callable(state_provider, name) for name in ("getProcessId", "getPid", "getProcessID")),
        "stateSets": _callable(state_provider, "getState"),
        "stateConstants": all(_constant(state_constants, name) is not None for name in STATE_NAMES),
        "eventListeners": any(_callable(events, name) for name in ("registerEventListener", "addAccessibilityListener", "addListener")),
    }


def read_states(obj, constants):
    if not _callable(obj, "getState"):
        return None
    try:
        state_set = obj.getState()
        contains = getattr(state_set, "contains", None)
        if not callable(contains):
            contains = getattr(state_set, "contains_state", None)
        if not callable(contains):
            return None
        states = set()
        for name in STATE_NAMES:
            constant = _constant(constants, name)
            if constant is None:
                return None
            if contains(constant):
                states.add(name)
        return states
    except Exception:
        return None


def assess_focus(capabilities, windows, target_window_id=None):
    if not capabilities.get("stateSets") or not capabilities.get("stateConstants"):
        return {"status": "unsupported", "detail": "STATE_APIS_UNSUPPORTED"}
    if not windows or any(window.get("states") is None for window in windows):
        return {"status": "unknown", "detail": "STATE_VALUES_UNKNOWN"}

    focused = [window for window in windows if "STATE_FOCUSED" in window["states"]]
    if len(focused) > 1:
        return {"status": "unknown", "detail": "MULTIPLE_FOCUSED_WINDOWS"}
    if not focused:
        return {"status": "no_focus", "detail": "NO_FOCUSED_STATE"}

    current = focused[0]
    if target_window_id is not None and current.get("id") != target_window_id:
        return {"status": "no_focus", "detail": "FOCUS_MISMATCH", "windowId": current.get("id")}
    if "STATE_ACTIVE" not in current["states"] or "STATE_SHOWING" not in current["states"]:
        return {"status": "no_focus", "detail": "WINDOW_NOT_ACTIVE", "windowId": current.get("id")}
    return {"status": "safe", "detail": "STATE_FOCUS_CONFIRMED", "windowId": current.get("id")}


def target_states(node, constants):
    states = read_states(node, constants)
    if states is None:
        return None
    return {
        "visible": "STATE_SHOWING" in states,
        "enabled": "STATE_ENABLED" in states and "STATE_SENSITIVE" in states,
        "sensitive": "STATE_SENSITIVE" in states,
        "showing": "STATE_SHOWING" in states,
        "states": sorted(states),
    }
