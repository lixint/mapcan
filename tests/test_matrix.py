"""Synthetic matrix tests; no private protocol data is stored in the repository."""
from openpyxl import Workbook, load_workbook

from mapcan.matrix import HEADERS, export_matrix, import_matrix, inspect_sheets
from mapcan.validate import validate_text


def test_matrix_roundtrip(tmp_path):
    src = tmp_path / "matrix.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "CAN0"
    ws.append(HEADERS)
    ws.append(["TestFrame", "Normal", "0x123", "NodeA to NodeB", "Cycle", 20, 8])
    r = [None] * 31
    r[7:28] = ["Speed", "测试转速", "Intel", 0, None, None, 16, "Unsigned", 0.5, -10,
               -10, 100, "0x0", "0xDC", "0x14", None, None, None, "rpm", None, "测试备注"]
    ws.append(r)
    r = [None] * 31
    r[7:28] = ["Status", "状态", "Motorola", 23, None, None, 8, "Unsigned", 1, 0,
               0, 255, "0x0", "0xFF", "0x0", None, None, None, None, "0：Off\n1：On", None]
    ws.append(r)
    wb.save(src)
    source, _ = import_matrix(src)
    res, report = validate_text(source)
    assert res.map is not None and not report.errors
    bus = res.map.buses[0]
    frame = bus.all_frames()[0]
    assert frame.can_id == 0x123 and not frame.receiver_names and not bus.devices
    assert frame.signals[0].initial == 0
    assert frame.signals[1].byte_order == "big_endian"
    out = export_matrix(res.map, tmp_path / "out.xlsx")
    wb2 = load_workbook(out, data_only=True)
    try:
        sh = wb2["CAN0"]
        assert tuple(c.value for c in sh[1]) == HEADERS
        assert sh["C2"].value == "0x123"
        assert sh["D2"].value is None
        assert sh["K4"].value == 23
        assert sh["J4"].value == "Motorola"
    finally:
        wb2.close()
    text2, _ = import_matrix(out)
    res2, report2 = validate_text(text2)
    assert res2.map is not None and not report2.errors
    assert res2.map.buses[0].all_frames()[0].signals[1].start_bit == frame.signals[1].start_bit


def test_matrix_rejects_wrong_header(tmp_path):
    import pytest

    path = tmp_path / "invalid.xlsx"
    wb = Workbook()
    wb.active.append(["Not a communication matrix"])
    wb.save(path)
    with pytest.raises(ValueError, match=r"Sheet!A1"):
        import_matrix(path)


def test_pgn_derived_from_id_not_column_d(tmp_path):
    path = tmp_path / "pgn.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "CAN0"
    ws.append(HEADERS)
    # PDU1: destination 0x42, source 0x17, PGN low byte must be zero.
    ws.append(["PDU1", "Normal", "0x18EA4217", "0xFFFF", "Cycle", 20, 8])
    # PDU2: PS belongs to PGN; same source address, no destination.
    ws.append(["PDU2", "Normal", "0x18F12317", "NodeA to NodeB", "Cycle", 20, 8])
    # EDP/DP bits are part of the 18-bit PGN.
    ws.append(["Page", "Normal", "0x19F23417", None, "Cycle", 20, 8])
    wb.save(path)
    source, _ = import_matrix(path, auto_create_nodes=True)
    res, report = validate_text(source)
    assert res.map is not None and not report.errors
    bus = res.map.buses[0]
    assert bus.protocol == "j1939"
    assert len(bus.devices) == 1 and bus.devices[0].address == 0x17
    f1, f2, f3 = bus.devices[0].frames
    assert (f1.can_id, f1.pgn, f1.priority, f1.destination) == (0x18EA4217, 0xEA00, 6, 0x42)
    assert (f2.can_id, f2.pgn, f2.priority, f2.destination) == (0x18F12317, 0xF123, 6, None)
    assert (f3.can_id, f3.pgn) == (0x19F23417, 0x1F234)
    assert all(not f.receiver_names for f in (f1, f2, f3))
    out = export_matrix(res.map, tmp_path / "pgn-out.xlsx")
    exported = load_workbook(out, data_only=True)
    try:
        assert [exported["CAN0"].cell(i, 4).value for i in (2, 3, 4)] == ["0xEA00", "0xF123", "0x1F234"]
    finally:
        exported.close()


def _make_matrix_sheet(ws, signal="TestSignal", maximum=3, invalid=None):
    ws.append(HEADERS)
    ws.append(["TestFrame", "Normal", "0x123", None, "Cycle", 20, 8])
    r = [None] * 31
    r[7:28] = [signal, "测试", "Intel", 0, None, None, 2, "Unsigned", 1, 0,
               0, maximum, "0x0", "0x3", "0x0", invalid, None, None, None, None, None]
    ws.append(r)


def test_matrix_requires_explicit_sheet_selection(tmp_path):
    import pytest

    path = tmp_path / "multi.xlsx"
    wb = Workbook()
    wb.active.title = "CAN0"
    _make_matrix_sheet(wb.active)
    _make_matrix_sheet(wb.create_sheet("CAN1"))
    wb.create_sheet("Notes").append(["Revision history"])
    wb.save(path)
    assert inspect_sheets(path) == [
        {"name": "CAN0", "compatible": True},
        {"name": "CAN1", "compatible": True},
        {"name": "Notes", "compatible": False},
    ]
    with pytest.raises(ValueError, match="请选择"):
        import_matrix(path)
    with pytest.raises(ValueError, match="工作表选择"):
        import_matrix(path, sheets=[])
    with pytest.raises(ValueError, match="工作表选择"):
        import_matrix(path, sheets=["Missing"])
    with pytest.raises(ValueError, match="Notes!A1"):
        import_matrix(path, sheets=["Notes"])
    source, _ = import_matrix(path, sheets=["CAN1"])
    res, report = validate_text(source)
    assert not report.errors and len(res.map.buses) == 1
    assert res.map.buses[0].title == "CAN1"
    source, _ = import_matrix(path, sheets=["CAN0", "CAN1"])
    res, report = validate_text(source)
    assert not report.errors and len(res.map.buses) == 2


def test_matrix_warning_has_original_cell_and_names(tmp_path):
    path = tmp_path / "warning.xlsx"
    wb = Workbook()
    wb.active.title = "CAN0"
    _make_matrix_sheet(wb.active, signal="Status", maximum=15)
    wb.save(path)
    _, warnings = import_matrix(path, lang="zh")
    assert any("CAN0!S3" in w and "TestFrame / Status" in w and "15" in w and "0～3" in w
               for w in warnings)


def test_matrix_native_validation_has_original_cells(tmp_path):
    path = tmp_path / "invalid_range.xlsx"
    wb = Workbook()
    wb.active.title = "CAN0"
    _make_matrix_sheet(wb.active, signal="Status", maximum=3, invalid="0x3")
    wb.save(path)
    _, warnings = import_matrix(path, lang="zh")
    assert any("CAN0!W3" in w and "TestFrame / Status" in w and "invalid-in-range" in w
               and "0x3" in w and "R3" in w and "S3" in w for w in warnings)


def test_matrix_bad_cell_reports_exact_location(tmp_path):
    import pytest

    path = tmp_path / "bad_cell.xlsx"
    wb = Workbook()
    wb.active.title = "CAN0"
    _make_matrix_sheet(wb.active)
    wb.active["K3"] = "not a number"
    wb.save(path)
    with pytest.raises(ValueError, match=r"CAN0!K3.*TestFrame / TestSignal"):
        import_matrix(path, lang="zh")


def test_matrix_defaults_and_optional_nodes(tmp_path):
    path = tmp_path / "nodes.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "CAN0"
    _make_matrix_sheet(ws, signal="Status")
    ws["C2"] = "0x18FFB0EF"
    ws["AA3"] = "0: Off\n1: On"
    wb.save(path)
    source, _ = import_matrix(path)
    res, report = validate_text(source)
    assert res.map is not None and not report.errors
    bus = res.map.buses[0]
    assert not bus.devices and len(bus.frames) == 1
    f = bus.frames[0]
    assert f.can_id == 0x18FFB0EF and f.pgn == 0xFFB0
    assert f.signals[0].encoding == "number"
    assert "value_description" in f.signals[0].comment
    source, _ = import_matrix(path, auto_create_nodes=True, use_enum=True)
    res, report = validate_text(source)
    assert res.map is not None and not report.errors
    bus = res.map.buses[0]
    assert len(bus.devices) == 1 and not bus.frames
    f = bus.devices[0].frames[0]
    assert bus.devices[0].address == 0xEF and f.can_id == 0x18FFB0EF
    assert f.signals[0].encoding == "enum"


def test_empty_map_defaults_to_explicit_can():
    from mapcan.web.newmap import new_map_text
    res, report = validate_text(new_map_text("empty", "Test"))
    assert res.map is not None and not report.errors
    assert res.map.buses[0].protocol == "can"


def test_export_timing_names_are_opt_in(tmp_path):
    from mapcan.export.dbc import bus_database

    path = tmp_path / "timing.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "CAN0"
    ws.append(HEADERS)
    ws.append(["Cyclic", "Normal", "0x101", None, "Cycle", 10, 8])
    ws.append(["EventOnly", "Normal", "0x102", None, "Event", None, 8])
    ws.append(["Both", "Normal", "0x103", None, "CycleAndEvent", 20, 8])
    ws.append(["Request", "Normal", "0x104", None, "OnRequest", None, 8])
    ws.append(["Unspecified", "Normal", "0x105", None, None, None, 8])
    wb.save(path)
    source, _ = import_matrix(path)
    result, report = validate_text(source)
    assert result.map is not None and not report.errors
    bus = result.map.buses[0]
    original = ["Cyclic", "EventOnly", "Both", "Request", "Unspecified"]
    expected = ["Cyclic_10ms", "EventOnly_Event", "Both_20ms_Event", "Request_OnRequest", "Unspecified"]
    for enabled, names in ((False, original), (True, expected)):
        output = export_matrix(result.map, tmp_path / f"out-{enabled}.xlsx", append_timing=enabled)
        book = load_workbook(output, data_only=True)
        try:
            assert [book["CAN0"].cell(i, 1).value for i in range(2, 7)] == names
        finally:
            book.close()
        assert [m.name for m in bus_database(result.map, bus, append_timing=enabled).messages] == names
    assert [f.name for f in bus.all_frames()] == original


def _reorder_matrix(ws, order, duplicate_remark=False):
    """Use synthetic rows rather than customer workbook contents."""
    rows = list(ws.values)
    ws.delete_rows(1, ws.max_row)
    for i, row in enumerate(rows):
        values = [row[j] if j is not None else ("Start Byte\n起始字节" if i == 0 else
                  (row[10] // 8 if row[10] is not None else None)) for j in order]
        if i == 0 and duplicate_remark:
            values[order.index(27)] = HEADERS[26]
        ws.append(values)


def test_matrix_reordered_headers_and_diagnostics(tmp_path):
    import pytest

    path = tmp_path / "reordered.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "CAN0"
    _make_matrix_sheet(ws, maximum=15)
    _reorder_matrix(ws, [*range(7), 11, 7, 8, 9, 10, *range(12, 31)])
    wb.save(path)
    assert inspect_sheets(path)[0]["compatible"]
    source, warnings = import_matrix(path)
    result, report = validate_text(source)
    assert not report.errors
    assert result.map.buses[0].frames[0].signals[0].start_bit == 0
    assert any("CAN0!S3" in w and "15" in w for w in warnings)
    ws["L3"] = "bad"
    wb.save(path)
    with pytest.raises(ValueError, match=r"CAN0!L3"):
        import_matrix(path)


def test_matrix_start_byte_and_duplicate_value_description(tmp_path):
    path = tmp_path / "variant.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "CAN2"
    _make_matrix_sheet(ws)
    ws["K3"] = 16
    ws["AA3"] = "0: Off\n1: On"
    ws["AB3"] = "second description retained"
    _reorder_matrix(ws, [*range(10), None, *range(10,31)], duplicate_remark=True)
    wb.save(path)
    assert inspect_sheets(path)[0]["compatible"]
    source, warnings = import_matrix(path)
    res, report = validate_text(source)
    assert not report.errors
    signal = res.map.buses[0].frames[0].signals[0]
    assert signal.start_bit == 16
    assert "second description retained" in signal.comment and "value_description" in signal.comment
    assert not any("起始字节" in w for w in warnings)
    ws["K3"] = 1
    wb.save(path)
    _, warnings = import_matrix(path)
    assert any("CAN2!K3" in w and "CAN2!L3" in w and "起始字节" in w for w in warnings)


def test_matrix_duplicate_critical_header_and_missing_field_rejected(tmp_path):
    import pytest

    path = tmp_path / "bad-headers.xlsx"
    wb = Workbook()
    ws = wb.active
    _make_matrix_sheet(ws)
    ws["AF1"] = HEADERS[2]
    wb.save(path)
    assert not inspect_sheets(path)[0]["compatible"]
    with pytest.raises(ValueError, match=r"Sheet!AF1"):
        import_matrix(path)
    ws["AF1"] = None
    ws["K1"] = None
    wb.save(path)
    assert not inspect_sheets(path)[0]["compatible"]
    with pytest.raises(ValueError, match="缺少表头"):
        import_matrix(path)


def test_matrix_corrected_spelling_and_extra_unknown_column(tmp_path):
    path = tmp_path / "aliases.xlsx"
    wb = Workbook()
    ws = wb.active
    _make_matrix_sheet(ws)
    ws["O1"] = "Data Type\n数据类型"
    ws["AD1"] = "Msg Nr. Of Repetition\n报文快速发送的次数"
    ws["AF1"] = "Custom column"
    wb.save(path)
    assert inspect_sheets(path)[0]["compatible"]
    source, _ = import_matrix(path)
    res, report = validate_text(source)
    assert res.map is not None and not report.errors
