"""The editing session of the web editor on its own: the disk, undo and redo, included files."""

from __future__ import annotations

import shutil

import pytest

from mapcan.web import session as S
from mapcan.web.session import EditorSession
from mapcan.web.yamlops import OpError

from .conftest import ROOT

GATEWAY_TITLE = ["buses", 0, "devices", 1, "title"]        # the gateway of tractor.yaml, in powertrain.yaml


@pytest.fixture
def minimal(tmp_path):
    p = tmp_path / "m.yaml"
    shutil.copyfile(ROOT / "examples" / "minimal.yaml", p)
    return p


@pytest.fixture
def tractor(tmp_path):
    for f in ("tractor.yaml", "powertrain.yaml"):
        shutil.copyfile(ROOT / "examples" / "tractor" / f, tmp_path / f)
    return tmp_path / "tractor.yaml"


def test_disk_changed(minimal):
    s = EditorSession(minimal)
    assert not s.disk_changed()
    minimal.write_bytes(b"\xff\xfe")          # not UTF-8 any more
    assert s.disk_changed()
    minimal.unlink()
    assert s.disk_changed()


def test_disk_changed_of_an_included_file(tractor):
    s = EditorSession(tractor)
    assert not s.disk_changed()
    part = tractor.parent / "powertrain.yaml"
    part.write_bytes(b"\xff\xfe")
    assert s.disk_changed()


def test_undo_and_redo_without_steps(minimal):
    s = EditorSession(minimal)
    assert not s.undo() and not s.redo()
    s.apply([{"op": "set", "path": ["document", "title"], "value": "New"}])
    assert s.undo() and "title: Example map" in s.text
    assert s.redo() and "title: New" in s.text
    assert not s.redo()


def test_recheck_builds_the_messages_again(minimal):
    s = EditorSession(minimal)
    version = s.version
    s.recheck()
    assert s.version == version + 1 and s.map is not None


def test_relative_name_on_another_drive(minimal, monkeypatch):
    s = EditorSession(minimal)

    def other_drive(path, start):
        raise ValueError("path is on mount 'D:', start on mount 'C:'")

    monkeypatch.setattr(S.os.path, "relpath", other_drive)
    assert s._rel(minimal.parent / "sub" / "part.yaml") == "part.yaml"


def test_save_as_writes_the_edited_included_files(tractor, tmp_path):
    s = EditorSession(tractor)
    s.apply([{"op": "set", "path": GATEWAY_TITLE, "value": "Gateway ECU"}])
    s.save_as(tmp_path / "copy.yaml")
    assert "title: Gateway ECU" in (tmp_path / "powertrain.yaml").read_text(encoding="utf-8")
    assert not s.dirty


def test_edit_of_an_included_file_that_cannot_be_read(tractor):
    s = EditorSession(tractor)
    (tractor.parent / "powertrain.yaml").unlink()
    s.parts.clear()
    with pytest.raises(OpError, match="powertrain.yaml"):
        s.apply([{"op": "set", "path": GATEWAY_TITLE, "value": "x"}])


def test_add_device_file_refusals(minimal):
    s = EditorSession(minimal)
    device = {"name": "node", "title": "Node", "node_id": 3, "frames": []}
    with pytest.raises(OpError, match="path not found"):
        s.add_device_file(["buses", 7], device, "devices/node.yaml")
    s.set_text("mapcan: [\n")
    with pytest.raises(OpError, match="syntax error"):
        s.add_device_file(["buses", 0], device, "devices/node.yaml")


def test_undo_removes_a_file_made_after_that_state(minimal):
    s = EditorSession(minimal)
    s.add_device_file(["buses", 0], {"name": "node", "title": "Node", "node_id": 3, "frames": []}, "devices/node.yaml")
    [part] = [p for p in s.parts.values() if p.created]
    assert part.text is not None
    assert s.undo()
    assert part.text is None and "include" not in s.text
    assert s.redo() and part.text is not None


def test_relocate_frame_undo_and_redo(tmp_path):
    p = tmp_path / "move.yaml"
    original = """mapcan: 2
document:
  title: Move
  language: en
buses:
  - name: can0
    title: CAN0
    protocol: can
    bitrate: 250000
    devices:
      - name: vcu
        title: VCU
      - name: bms
        title: BMS
    frames:
      - name: status
        id: 0x123
        length: 8
        receivers: [bms]
        signals:
          - name: speed
            encoding: number
            start_bit: 0
            bit_length: 16
            # Keep this signal annotation
            factor: 0.1
"""
    p.write_text(original, encoding="utf-8")
    s = EditorSession(p)
    assert s.map is not None
    fp = ["buses", 0, "frames", 0]
    destination = ["buses", 0, "devices", 0, "frames"]
    assert s.apply([{"op": "relocate_frame", "path": fp, "destination": destination}])
    assert s.map is not None
    bus = s.map.buses[0]
    assert not bus.frames
    f = bus.devices[0].frames[0]
    assert f.name == "status" and f.can_id == 0x123
    assert f.sender_name == "vcu" and f.receiver_names == ["bms"]
    assert f.signals[0].factor == 0.1
    assert "# Keep this signal annotation" in s.text
    assert s.undo() and s.text == original
    assert s.redo() and s.map.buses[0].devices[0].frames[0].name == "status"


def test_relocate_signal_undo_and_redo(tmp_path):
    p = tmp_path / "signal_move.yaml"
    original = """mapcan: 2
document:
  title: Signal move
  language: en
buses:
  - name: can0
    protocol: can
    bitrate: 250000
    frames:
      - name: msg1
        id: 0x123
        length: 8
        signals:
          - name: sg1
            encoding: number
            start_bit: 0
            bit_length: 8
            factor: 0.5
      - name: msg2
        id: 0x124
        length: 8
        signals: []
"""
    p.write_text(original, encoding="utf-8")
    s = EditorSession(p)
    assert s.map is not None
    source = ["buses", 0, "frames", 0, "signals", 0]
    dest = ["buses", 0, "frames", 1, "signals"]
    assert s.apply([
        {"op": "relocate_signal", "path": source, "destination": dest, "index": 0, "copy": False},
        {"op": "set_layout", "path": [*dest, 0], "start_bit": 16, "bit_length": 8},
    ])
    assert s.map is not None
    f1, f2 = s.map.buses[0].frames
    assert not f1.signals and f2.signals[0].start_bit == 16 and f2.signals[0].factor == 0.5
    assert s.undo() and s.text == original
    assert s.redo() and s.map.buses[0].frames[1].signals[0].name == "sg1"


def test_cross_bus_frame_assignment_undo_redo(tmp_path):
    p = tmp_path / "cross_bus.yaml"
    original = """mapcan: 2
document:
  title: Cross bus
  language: en
buses:
  - name: can0
    protocol: can
    bitrate: 250000
    devices:
      - name: source
        title: Source
        frames:
          - name: status
            id: 0x123
            length: 8
            receivers: [listener]
            signals:
              - {name: speed, encoding: number, byte: 0, factor: 0.5}
      - name: listener
        title: Listener
  - name: can1
    protocol: can
    bitrate: 500000
    devices:
      - name: target
        title: Target
"""
    p.write_text(original, encoding="utf-8")
    s = EditorSession(p)
    assert s.map is not None
    fp = ["buses", 0, "devices", 0, "frames", 0]
    dest = ["buses", 1, "devices", 0, "frames"]
    assert s.apply([
        {"op": "set", "path": [*fp, "receivers"], "value": None},
        {"op": "relocate_frame", "path": fp, "destination": dest},
    ])
    assert s.map is not None
    a, b = s.map.buses
    assert not a.devices[0].frames
    f = b.devices[0].frames[0]
    assert f.name == "status" and f.can_id == 0x123 and f.sender_name == "target"
    assert f.receiver_names == [] and f.signals[0].factor == 0.5
    assert s.undo() and s.text == original
    assert s.redo() and s.map.buses[1].devices[0].frames[0].name == "status"
