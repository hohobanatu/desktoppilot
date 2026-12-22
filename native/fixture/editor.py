#!/usr/bin/env python3
import json
import os
import uuid

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk
from atomic_write import write_text_atomic

SCRATCH = os.environ.get("DESKTOP_PILOT_SCRATCH_DIR")
HOME = os.environ.get("HOME")
PRIVATE_HOME = os.environ.get("DESKTOP_PILOT_PRIVATE_HOME")
if not SCRATCH or not HOME or not PRIVATE_HOME or HOME != PRIVATE_HOME:
    raise SystemExit(1)
if os.environ.get("DESKTOP_PILOT_ISOLATED") != "1" or os.environ.get("DESKTOP_PILOT_NO_REAL_DESKTOP") != "1":
    raise SystemExit(1)
if not os.environ.get("DISPLAY") or os.environ.get("DISPLAY") != os.environ.get("DESKTOP_PILOT_PRIVATE_DISPLAY"):
    raise SystemExit(1)
if not os.environ.get("DBUS_SESSION_BUS_ADDRESS") or os.environ.get("DBUS_SESSION_BUS_ADDRESS") != os.environ.get("DESKTOP_PILOT_PRIVATE_DBUS"):
    raise SystemExit(1)
try:
    inside = os.path.commonpath([os.path.abspath(HOME), os.path.abspath(SCRATCH)]) == os.path.abspath(HOME)
except ValueError:
    inside = False
if not inside:
    raise SystemExit(1)
os.makedirs(SCRATCH, exist_ok=True)

METADATA_PATH = os.environ.get("DESKTOP_PILOT_FIXTURE_METADATA") or os.path.join(HOME, "desktoppilot-fixture.json")
CONFIG_PATH = os.environ.get("DESKTOP_PILOT_FIXTURE_CONFIG")
CONFIG_KEYS = {
    "singleDocument", "duplicateSave", "hiddenSave", "hiddenDuplicate", "reorder",
    "disabledSave", "startupModal", "refuseOverwrite", "fakeSuccess", "delayedWrite",
    "wrongContent", "confirmSave", "otherOperationWrite", "conflictingWrites",
}
config = {}
if CONFIG_PATH:
    with open(CONFIG_PATH, "r", encoding="utf-8") as handle:
        loaded = json.load(handle)
    if not isinstance(loaded, dict) or any(key not in CONFIG_KEYS or not isinstance(value, bool) for key, value in loaded.items()):
        raise SystemExit(1)
    config = loaded


def process_start_ticks(pid):
    with open("/proc/{}/stat".format(pid), "r", encoding="ascii") as handle:
        data = handle.read()
    remainder = data[data.rfind(")") + 2:].split()
    return int(remainder[19])


INSTANCE = uuid.uuid4().hex
DOCUMENTS = {"doc-a": "alpha\n", "doc-b": "beta\n"}
WINDOW_DOCUMENTS = [("win-doc-a", "doc-a")]
if not config.get("singleDocument"):
    WINDOW_DOCUMENTS.append(("win-doc-b", "doc-b"))


def accessible_name(widget, name):
    try:
        widget.get_accessible().set_name(name)
    except Exception:
        pass


def make_metadata():
    metadata = {
        "schema": "dp-native-fixture@1",
        "app": "desktoppilot-fixture",
        "instance": INSTANCE,
        "pid": os.getpid(),
        "processStartedAt": process_start_ticks(os.getpid()),
        "scratch": os.path.abspath(SCRATCH),
        "windows": [{"id": window, "document": document} for window, document in WINDOW_DOCUMENTS],
        "documents": [
            {"id": document, "window": window, "file": document + ".txt"}
            for window, document in WINDOW_DOCUMENTS
        ],
    }
    write_text_atomic(METADATA_PATH, json.dumps(metadata, sort_keys=True, separators=(",", ":")) + "\n")
    os.chmod(METADATA_PATH, 0o600)


class EditorWindow(Gtk.Window):
    def __init__(self, window_id, document):
        super().__init__(title="Editor")
        self.window_id = window_id
        self.document = document
        self.set_default_size(420, 360)
        self.set_name("desktoppilot-fixture")
        accessible_name(self, "fixture-window:" + window_id)

        outer = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        outer.set_border_width(8)
        self.add(outer)

        self.switcher = Gtk.ComboBoxText()
        self.switcher.set_name("document-switcher")
        accessible_name(self.switcher, "fixture-switcher:" + document)
        for identifier, label in (("doc-a", "Document A"), ("doc-b", "Document B")):
            self.switcher.append(id=identifier, text=label)
        self.switcher.set_active_id(document)
        self.switcher.connect("changed", self.on_switch)
        outer.pack_start(self.switcher, False, False, 0)

        self.text = Gtk.TextView()
        self.text.set_name("document-text")
        accessible_name(self.text, "fixture-document:" + document + ":text")
        self.text.get_buffer().set_text(DOCUMENTS[document])
        outer.pack_start(self.text, True, True, 0)

        self.password = Gtk.Entry()
        self.password.set_name("password-entry")
        self.password.set_visibility(False)
        self.password.set_placeholder_text("Password")
        accessible_name(self.password, "fixture-target:password:" + document + ":secret")
        outer.pack_start(self.password, False, False, 0)

        buttons = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        outer.pack_start(buttons, False, False, 0)
        self.save = Gtk.Button(label="Save")
        self.save.set_name("save-button")
        accessible_name(self.save, "fixture-target:save:" + document + ":main")
        self.save.connect("clicked", self.on_save)
        self.export = Gtk.Button(label="Export")
        self.export.set_name("export-button")
        accessible_name(self.export, "fixture-target:export:" + document + ":main")
        self.export.connect("clicked", self.on_export)
        if config.get("reorder"):
            buttons.pack_start(self.export, False, False, 0)
            buttons.pack_start(self.save, False, False, 0)
        else:
            buttons.pack_start(self.save, False, False, 0)
            buttons.pack_start(self.export, False, False, 0)
        if config.get("duplicateSave"):
            duplicate = Gtk.Button(label="Save")
            duplicate.set_name("duplicate-save-button")
            accessible_name(duplicate, "fixture-target:save:" + document + ":duplicate")
            duplicate.connect("clicked", self.on_save)
            if config.get("hiddenDuplicate"):
                duplicate.set_no_show_all(True)
                duplicate.hide()
            buttons.pack_start(duplicate, False, False, 0)
        if config.get("disabledSave"):
            self.save.set_sensitive(False)
        if config.get("hiddenSave"):
            self.save.set_no_show_all(True)
            self.save.hide()
        if config.get("startupModal") and document == "doc-a":
            dialog = Gtk.MessageDialog(
                transient_for=self,
                flags=Gtk.DialogFlags.MODAL,
                message_type=Gtk.MessageType.WARNING,
                buttons=Gtk.ButtonsType.CLOSE,
                text="Unexpected fixture dialog",
            )
            accessible_name(dialog, "fixture-dialog:unexpected")
            self.startup_dialog = dialog
            dialog.show()

        self.delayed = Gtk.CheckButton(label="Delayed write")
        self.delayed.set_name("delayed-mode")
        accessible_name(self.delayed, "fixture-control:delayed:" + document)
        outer.pack_start(self.delayed, False, False, 0)
        self.fake = Gtk.CheckButton(label="Fake success")
        self.fake.set_name("fake-mode")
        accessible_name(self.fake, "fixture-control:fake:" + document)
        outer.pack_start(self.fake, False, False, 0)
        self.confirm = Gtk.CheckButton(label="Confirm before save")
        self.confirm.set_name("confirm-mode")
        accessible_name(self.confirm, "fixture-control:confirm:" + document)
        outer.pack_start(self.confirm, False, False, 0)
        self.wrong = Gtk.CheckButton(label="Wrong content")
        self.wrong.set_name("wrong-mode")
        accessible_name(self.wrong, "fixture-control:wrong:" + document)
        outer.pack_start(self.wrong, False, False, 0)
        if config.get("fakeSuccess"):
            self.fake.set_active(True)
        if config.get("delayedWrite"):
            self.delayed.set_active(True)
        if config.get("wrongContent"):
            self.wrong.set_active(True)
        if config.get("confirmSave"):
            self.confirm.set_active(True)

        self.status = Gtk.Label(label="ready")
        self.status.set_name("status-label")
        accessible_name(self.status, "fixture-status:" + document)
        outer.pack_start(self.status, False, False, 0)
        self.connect("destroy", self.on_destroy)

    def on_destroy(self, _widget):
        if not any(window.get_visible() for window in Gtk.Window.list_toplevels() if not isinstance(window, Gtk.MessageDialog)):
            Gtk.main_quit()

    def on_switch(self, _widget):
        selected = self.switcher.get_active_id()
        if selected in DOCUMENTS:
            self.document = selected
            self.text.get_buffer().set_text(DOCUMENTS[selected])

    def on_save(self, _button):
        if self.fake.get_active():
            self.status.set_text("Saved (fake)")
            return
        if self.confirm.get_active():
            dialog = Gtk.MessageDialog(
                transient_for=self,
                flags=Gtk.DialogFlags.MODAL,
                message_type=Gtk.MessageType.QUESTION,
                buttons=Gtk.ButtonsType.YES_NO,
                text="Save changes?",
            )
            accessible_name(dialog, "fixture-dialog:save-confirm")
            for response, identifier in ((Gtk.ResponseType.YES, "yes"), (Gtk.ResponseType.NO, "no")):
                button = dialog.get_widget_for_response(response)
                if button is not None:
                    accessible_name(button, "fixture-target:confirm:" + self.document + ":" + identifier)
            self.confirmation_dialog = dialog
            dialog.connect("response", self.on_confirmation_response)
            dialog.show()
            return
        self.proceed_save()

    def on_confirmation_response(self, dialog, response):
        dialog.destroy()
        self.confirmation_dialog = None
        if response != Gtk.ResponseType.YES:
            self.status.set_text("cancelled")
            return
        self.proceed_save()

    def proceed_save(self):
        if config.get("refuseOverwrite") and os.path.exists(os.path.join(SCRATCH, self.document + ".txt")):
            self.status.set_text("overwrite refused")
            return
        if config.get("otherOperationWrite"):
            path = os.path.join(SCRATCH, "export-" + self.document + ".txt")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(self.text.get_buffer().get_text(
                    self.text.get_buffer().get_start_iter(),
                    self.text.get_buffer().get_end_iter(),
                    True,
                ))
            self.status.set_text("other operation finished")
            return
        if config.get("conflictingWrites"):
            self.write_document()
            GLib.timeout_add(150, self.write_wrong_document)
            return
        if self.delayed.get_active():
            self.status.set_text("save scheduled")
            GLib.timeout_add(250, self.write_document)
        else:
            self.write_document()

    def write_document(self):
        content = self.text.get_buffer().get_text(
            self.text.get_buffer().get_start_iter(),
            self.text.get_buffer().get_end_iter(),
            True,
        )
        if self.wrong.get_active():
            content = "wrong content\n"
        path = os.path.join(SCRATCH, self.document + ".txt")
        write_text_atomic(path, content)
        self.status.set_text("write finished")
        return False

    def write_wrong_document(self):
        path = os.path.join(SCRATCH, self.document + ".txt")
        write_text_atomic(path, "wrong content\n")
        self.status.set_text("wrong write finished")
        return False

    def on_export(self, _button):
        path = os.path.join(SCRATCH, "export-" + self.document + ".txt")
        content = self.text.get_buffer().get_text(
            self.text.get_buffer().get_start_iter(),
            self.text.get_buffer().get_end_iter(),
            True,
        )
        try:
            with open(path, "x", encoding="utf-8") as handle:
                handle.write(content)
            self.status.set_text("export finished")
        except FileExistsError:
            self.status.set_text("export collision")


def main():
    make_metadata()
    windows = [EditorWindow(window, document) for window, document in WINDOW_DOCUMENTS]
    for window in windows:
        window.show_all()
    if config.get("hiddenSave"):
        for window in windows:
            window.save.hide()
    Gtk.main()


if __name__ == "__main__":
    main()
