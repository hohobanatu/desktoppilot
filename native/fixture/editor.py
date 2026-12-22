#!/usr/bin/env python3
import os
import uuid

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk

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
with open(os.path.join(HOME, "desktoppilot-instance"), "w", encoding="utf-8") as handle:
    handle.write(uuid.uuid4().hex)

DOCUMENTS = {"doc-a": "alpha\n", "doc-b": "beta\n"}


class EditorWindow(Gtk.Window):
    def __init__(self, document):
        super().__init__(title="Editor")
        self.document = document
        self.set_default_size(420, 320)
        self.set_name("desktoppilot-fixture")
        try:
            self.get_accessible().set_name("desktoppilot-fixture")
        except Exception:
            pass

        outer = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        outer.set_border_width(8)
        self.add(outer)

        self.switcher = Gtk.ComboBoxText()
        self.switcher.set_name("document-switcher")
        for identifier, label in (("doc-a", "Document A"), ("doc-b", "Document B")):
            self.switcher.append(id=identifier, text=label)
        self.switcher.set_active_id(document)
        self.switcher.connect("changed", self.on_switch)
        outer.pack_start(self.switcher, False, False, 0)

        self.text = Gtk.TextView()
        self.text.set_name("document-text")
        self.text.get_buffer().set_text(DOCUMENTS[document])
        outer.pack_start(self.text, True, True, 0)

        self.password = Gtk.Entry()
        self.password.set_name("password-entry")
        self.password.set_visibility(False)
        self.password.set_placeholder_text("Password")
        outer.pack_start(self.password, False, False, 0)

        buttons = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        outer.pack_start(buttons, False, False, 0)
        self.save = Gtk.Button(label="Save")
        self.save.set_name("save-button")
        self.save.connect("clicked", self.on_save)
        buttons.pack_start(self.save, False, False, 0)
        self.export = Gtk.Button(label="Export")
        self.export.set_name("export-button")
        self.export.connect("clicked", self.on_export)
        buttons.pack_start(self.export, False, False, 0)

        self.delayed = Gtk.CheckButton(label="Delayed write")
        self.delayed.set_name("delayed-mode")
        outer.pack_start(self.delayed, False, False, 0)
        self.fake = Gtk.CheckButton(label="Fake success")
        self.fake.set_name("fake-mode")
        outer.pack_start(self.fake, False, False, 0)
        self.confirm = Gtk.CheckButton(label="Confirm before save")
        self.confirm.set_name("confirm-mode")
        outer.pack_start(self.confirm, False, False, 0)
        self.wrong = Gtk.CheckButton(label="Wrong content")
        self.wrong.set_name("wrong-mode")
        outer.pack_start(self.wrong, False, False, 0)

        self.status = Gtk.Label(label="ready")
        self.status.set_name("status-label")
        outer.pack_start(self.status, False, False, 0)
        self.connect("destroy", Gtk.main_quit)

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
            response = dialog.run()
            dialog.destroy()
            if response != Gtk.ResponseType.YES:
                self.status.set_text("cancelled")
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
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(content)
        self.status.set_text("write finished")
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
    first = EditorWindow("doc-a")
    first.show_all()
    if os.environ.get("DESKTOP_PILOT_SINGLE_DOCUMENT") != "1":
        second = EditorWindow("doc-b")
        second.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
