"""Source-aware spelling conflict details and atomic fixes in the web editor."""

from fastapi.testclient import TestClient

from mapcan.web.app import create_app
from mapcan.web.session import EditorSession
from .test_include import MAIN, COMMON, write


def _group(state):
    return next(g for g in state["name_conflicts"] if g["key"] == "OFF")


def _ops(group, target):
    return [{"op": "set", "path": s["node"], "value": target}
            for s in group["sources"] if s["name"] != target]


def test_conflict_included_named_table_and_undo(tmp_path):
    # The main named table is used twice; the included table is a separate source.
    path = write(tmp_path, common=COMMON.replace("faults: {0: OK, 1: FAULT}",
        "faults: {0: {name: Off, description: keep}, 1: FAULT}"))
    with TestClient(create_app(EditorSession(path))) as client:
        before = client.get("/api/state").json()
        group = _group(before)
        assert group["preferred"] == "OFF"
        assert [(v["name"], len(v["occurrences"])) for v in group["variants"]] == [("OFF", 2), ("Off", 1)]
        assert len(group["sources"]) == 2 and group["unresolved"] == 0 and not group["duplicate"]
        off = next(s for s in group["sources"] if s["name"] == "Off")
        assert off["node"] == ["value_tables", "faults", 0, "name"]
        assert off["file"] == "common.yaml" and off["line"] == 2
        result = client.post("/api/ops", headers={"X-Mapcan-Session": str(before["session_id"])},
            json={"expected_version": before["version"], "ops": _ops(group, "OFF")})
        assert result.status_code == 200, result.text
        after = result.json()
        assert after["name_conflicts"] == []
        assert "name: OFF" in after["parts"]["common.yaml"]
        assert "description: keep" in after["parts"]["common.yaml"]
        assert after["text"] == before["text"]
        undo = client.post("/api/undo").json()
        assert undo["parts"]["common.yaml"] == before["parts"]["common.yaml"]
        assert _group(undo)["unresolved"] == 0
        assert client.post("/api/redo").json()["name_conflicts"] == []


SHARED = """\
mapcan: 2
document: {title: Test, language: en}
buses:
  - name: can1
    protocol: can
    structures:
      mode:
        values: {1: OFF, 2: ON}
    devices:
      - name: vcu
        structures:
          mode:
            values: {1: {name: Off, description: keep}}
        frames:
          - name: f1
            id: 0x100
            length: 2
            signals:
              - {name: a, encoding: enum, byte: 0, byte_length: 1, values: 'structure:mode'}
              - {name: b, encoding: enum, byte: 1, byte_length: 1, values: 'structure:mode'}
      - name: hcu
        frames:
          - name: f2
            id: 0x200
            length: 2
            signals:
              - {name: c, encoding: enum, byte: 0, byte_length: 1, values: 'structure:mode'}
              - {name: d, encoding: enum, byte: 1, byte_length: 1, values: {3: off}}
"""


def test_conflict_shared_override_inline_and_deduplicated_source(tmp_path):
    p = tmp_path / "map.yaml"
    p.write_text(SHARED, encoding="utf-8")
    with TestClient(create_app(EditorSession(p))) as client:
        before = client.get("/api/state").json()
        group = _group(before)
        assert group["preferred"] == "Off"
        assert group["unresolved"] == 0 and not group["duplicate"]
        assert len(group["sources"]) == 3
        own = next(s for s in group["sources"] if s["name"] == "Off")
        assert own["node"] == ["buses", 0, "devices", 0, "structures", "mode", "values", 1, "name"]
        assert len(next(v for v in group["variants"] if v["name"] == "Off")["occurrences"]) == 2
        assert len(_ops(group, "OFF")) == 2
        response = client.post("/api/ops", headers={"X-Mapcan-Session": str(before["session_id"])},
            json={"expected_version": before["version"], "ops": _ops(group, "OFF")})
        assert response.status_code == 200, response.text
        after = response.json()
        assert after["name_conflicts"] == []
        bus = after["data"]["buses"][0]
        assert bus["devices"][0]["structures"]["mode"]["values"]["1"] == {"name": "OFF", "description": "keep"}
        assert bus["devices"][1]["frames"][0]["signals"][1]["values"] == {"3": "OFF"}
        assert bus["devices"][0]["frames"][0]["signals"][0]["values"] == "structure:mode"
        assert client.post("/api/undo").json()["text"] == before["text"]


def test_name_conflict_rule_can_still_be_disabled(tmp_path):
    p = write(tmp_path, main=MAIN.replace("buses:", "lint: {disable: [name-inconsistent]}\nbuses:", 1),
              common=COMMON.replace("faults: {0: OK, 1: FAULT}", "faults: {0: Off, 1: FAULT}"))
    with TestClient(create_app(EditorSession(p))) as client:
        state = client.get("/api/state").json()
        assert state["name_conflicts"] == []
        assert not any(d["code"] == "name-inconsistent" for d in state["diagnostics"])


def test_conflict_details_marks_duplicate_name_risk(tmp_path):
    p = tmp_path / "map.yaml"
    p.write_text(SHARED.replace("values: {3: off}", "values: {3: off, 4: OFF}"), encoding="utf-8")
    with TestClient(create_app(EditorSession(p))) as client:
        assert _group(client.get("/api/state").json())["duplicate"]


def test_conflict_details_protects_excluded_source_value(tmp_path):
    p = tmp_path / "map.yaml"
    # Neither consuming device uses the second value in the bus structure.
    text = SHARED.replace("values: {1: OFF, 2: ON}", "values: {1: OFF, 2: Off}")
    text = text.replace("values: {1: {name: Off, description: keep}}",
                        "excluded: [2]\n            values: {1: {name: Off, description: keep}}")
    text = text.replace("      - name: hcu\n        frames:",
                        "      - name: hcu\n        structures:\n          mode: {excluded: [2]}\n        frames:")
    p.write_text(text, encoding="utf-8")
    with TestClient(create_app(EditorSession(p))) as client:
        group = _group(client.get("/api/state").json())
        assert group["unresolved"] == 0
        assert group["duplicate"]
