"""Stub `flpianoroll` module + .pyscript loader for tests (built from the API notes)."""

import importlib.machinery
import importlib.util
import os
import sys
import types

sys.dont_write_bytecode = True

PIANOROLL_DIR = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "pianoroll"
)


class Note:
    def __init__(self, number=60, time=0, length=96, velocity=0.8, selected=False):
        self.number = number
        self.time = time
        self.length = length
        self.velocity = velocity
        self.selected = selected

    def clone(self):
        return Note(self.number, self.time, self.length, self.velocity, self.selected)


class Marker:
    def __init__(self):
        self.time = 0
        self.name = ""
        self.mode = 0


class Score:
    def __init__(self, ppq=96, tsnum=4, tsden=4):
        self.PPQ = ppq
        self.tsnum = tsnum
        self.tsden = tsden
        self.notes = []
        self.markers = []

    @property
    def noteCount(self):
        return len(self.notes)

    @property
    def markerCount(self):
        return len(self.markers)

    def addNote(self, note):
        self.notes.append(note)

    def getNote(self, i):
        return self.notes[i]

    def deleteNote(self, i):
        del self.notes[i]

    def addMarker(self, marker):
        self.markers.append(marker)

    def getMarker(self, i):
        return self.markers[i]

    def deleteMarker(self, i):
        del self.markers[i]


class _DialogBase:
    def __init__(self, title="", description=""):
        self.title = title
        self.inputs = {}  # name -> value

    def _add(self, name, value, *rest):
        self.inputs[name] = value

    def _get(self, name):
        return self.inputs[name]

    def set(self, name, value):
        assert name in self.inputs, "unknown control %r" % name
        self.inputs[name] = value


class ScriptDialogCaps(_DialogBase):
    """Stub-style CapitalCase API."""

    def AddInputKnob(self, name, value, lo, hi, hint=""):
        self._add(name, value)

    def AddInputCombo(self, name, options, value, hint=""):
        self._add(name, value)

    def AddInputCheckbox(self, name, value, hint=""):
        self._add(name, value)

    def GetInputValue(self, name):
        return self._get(name)


class ScriptDialogLower(_DialogBase):
    """Manual-style lowerCamel API."""

    def addInputKnob(self, name, value, lo, hi, hint=""):
        self._add(name, value)

    def addInputCombo(self, name, options, value, hint=""):
        self._add(name, value)

    def addInputCheckbox(self, name, value, hint=""):
        self._add(name, value)

    def getInputValue(self, name):
        return self._get(name)


def make_stub(dialog_cls=ScriptDialogCaps, score=None):
    mod = types.ModuleType("flpianoroll")
    mod.ScriptDialog = dialog_cls
    mod.Note = Note
    mod.Marker = Marker
    mod.score = score if score is not None else Score()
    return mod


def load_pyscript(filename, stub):
    """Load a .pyscript with `stub` injected as the flpianoroll module."""
    path = os.path.join(PIANOROLL_DIR, filename)
    sys.modules["flpianoroll"] = stub
    name = "pyscript_" + "".join(c if c.isalnum() else "_" for c in filename)
    loader = importlib.machinery.SourceFileLoader(name, path)
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module
