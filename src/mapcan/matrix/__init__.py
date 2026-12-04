"""Independent A:AE communication-matrix format (not the native mapcan Excel document).

No project-specific workbook or example data is embedded in this module.
"""
from __future__ import annotations

import io
import json
import math
import os
import re
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from ruamel.yaml import YAML

from .. import bits
from ..model import MapCan, enum_entries, text
from ..protocols import j1939_decode
from ..export_names import frame_export_name
from ..validate import validate_text

HEADERS = (
    "Msg Name\n报文名称", "Msg Type\n报文类型", "Msg ID\n报文标识符", "PGN\n参数组编号",
    "Msg Send Type\n报文发送类型", "Msg Cycle Time (ms)\n报文周期时间", "Msg Length (Byte)\n报文长度",
    "Signal Name\n信号名称", "Signal Description\n信号描述", "Byte Order\n排列格式(Intel/Motorola)",
    "Start Bit\n起始位", "SPN\n可疑参数编号", "Signal Send Type\n信号发送类型", "Bit Length (Bit)\n信号长度",
    "Date Type\n数据类型", "Resolution\n精度", "Offset\n偏移量", "Signal Min. Value (phys)\n物理最小值",
    "Signal Max. Value (phys)\n物理最大值", "Signal Min. Value (Hex)\n总线最小值",
    "Signal Max. Value (Hex)\n总线最大值", "Initial Value (Hex)\n初始值", "Invalid Value(Hex)\n无效值",
    "Error Value(hex)\n错误值", "Inactive Value (Hex)\n非使能值", "Unit\n单位",
    "Signal Value Description\n信号值描述", "备注\nRemark", "Msg Cycle Time Fast(ms)\n报文发送的快速周期(ms)",
    "Msg Nr. Of Reption\n报文快速发送的次数", "Msg Delay Time(ms)\n报文延时时间(ms)",
)
WIDTHS = (40.44, 11.44, 14.22, 10.66, 12.55, 14, 12.44, 28.89, 39, 15.89, 9.11, 11.11, 12.44,
          7.55, 9.55, 10.89, 8.33, 12.55, 19.11, 12, 21.22, 12.55, 12.22, 10.89, 11.55, 8.44,
          53.11, 54.78, 40.44, 13.22, 11.55)
META = "\n[Excel matrix metadata] "
NUMBER = r"(?:0[xX][0-9a-fA-F]+|[+-]?\d+)"
CHOICE = re.compile(rf"^\s*({NUMBER})(?:\s*[~～–-]\s*({NUMBER}))?(?:\s*[:：=]\s*|\s+)(\S.*)$")


def _string(value) -> str:
    return "" if value is None else str(value).replace("_x000D_", "").strip()


def _int(value) -> int:
    if isinstance(value, bool):
        raise ValueError("boolean is not an integer")
    if isinstance(value, (int, float)):
        if int(value) != value:
            raise ValueError(f"not an integer: {value}")
        return int(value)
    s = _string(value)
    return int(s, 16 if s.lower().startswith("0x") else 10)


def _float(value, default=None):
    if value in (None, ""):
        return default
    result = float(value)
    if not math.isfinite(result):
        raise ValueError("non-finite number")
    return result


def _name(value, used: set[str], prefix: str) -> str:
    base = re.sub(r"[^a-zA-Z0-9_]+", "_", _string(value)).strip("_") or prefix
    if base[0].isdigit():
        base = prefix + "_" + base
    name, n = base, 2
    while name.casefold() in used:
        name = f"{base}_{n}"
        n += 1
    used.add(name.casefold())
    return name


def _comment(note: str, meta: dict) -> str:
    return note + (META + json.dumps(meta, ensure_ascii=False, separators=(",", ":")) if meta else "")


def _split_comment(note: str) -> tuple[str, dict]:
    main, sep, tail = note.rpartition(META)
    if sep:
        try:
            obj = json.loads(tail)
            if isinstance(obj, dict):
                return main, obj
        except ValueError:
            pass
    return note, {}


def _choices(value, maximum: int) -> dict:
    """Only unambiguous, bounded enumeration lines are converted; prose remains prose."""
    out, used = {}, set()
    for line in _string(value).splitlines():
        if not line.strip():
            continue
        m = CHOICE.fullmatch(line.strip())
        if not m:
            return {}
        a, b = _int(m[1]), _int(m[2] or m[1])
        label = m[3].strip()
        # Counter descriptions and ranges with arbitrary prose are not value tables.
        if b != a and not re.match(r"^(reserved|保留|未定义)\b|^保留", label, re.I):
            return {}
        if a < 0 or b < a or b > maximum or b - a > 255 or len(out) + b - a + 1 > 256:
            return {}
        for v in range(a, b + 1):
            if v in out:
                return {}
            name = _name(label if a == b else f"{label}_{v}", used, f"Value_{v}")
            out[v] = {"name": name, "description": label}
    return out


def _raw(value):
    s = _string(value)
    if not s:
        return None
    if re.search(r"[~,，;；\n]", s) or ".." in s:
        items = []
        for item in re.split(r"[,，;；\n]+", s):
            item = item.strip()
            if not item:
                continue
            parts = re.split(r"\s*(?:\.\.|~|～)\s*", item)
            if len(parts) == 2:
                lo, hi = map(_int, parts)
                if hi < lo:
                    raise ValueError("invalid raw range")
                items.append(f"{hex(lo)}..{hex(hi)}")
            else:
                items.append(_int(item))
        return items
    return _int(value)


def _header(s) -> str:
    return re.sub(r"\s+", "", _string(s)).casefold()


class MatrixInputError(ValueError):
    """An error already annotated with its Excel source location."""


# Map input columns to the canonical export order, without fuzzy matching.
START_BYTE = "Start Byte\n起始字节"
_HEADER_INDEX = {_header(h): i for i, h in enumerate(HEADERS)}
_HEADER_INDEX[_header("Data Type\n数据类型")] = 14
_HEADER_INDEX[_header("Msg Nr. Of Repetition\n报文快速发送的次数")] = 29


def _column_map(header, sheet, zh):
    """Canonical column -> physical column, plus optional Start Byte.

    In the 32-column variant, the second Signal Value Description header
    replaces Remark. Preserve that column as remarks, not as enum data.
    """
    found = {}
    duplicates = []
    start_byte = None
    for col, cell in enumerate(header):
        key = _header(cell)
        if key == _header(START_BYTE):
            if start_byte is not None:
                raise MatrixInputError(f"{sheet}!{get_column_letter(col + 1)}1: " +
                                       ("起始字节表头重复" if zh else "Duplicate Start Byte header"))
            start_byte = col
        elif key in _HEADER_INDEX:
            canonical = _HEADER_INDEX[key]
            if canonical in found:
                duplicates.append((canonical, col))
            else:
                found[canonical] = col
    if len(duplicates) == 1 and duplicates[0][0] == 26 and 27 not in found and start_byte is not None:
        found[27] = duplicates.pop()[1]
    if duplicates:
        index, col = duplicates[0]
        raise MatrixInputError(f"{sheet}!{get_column_letter(col + 1)}1: " +
                               (f"重复表头：{HEADERS[index]!r}" if zh else f"Duplicate header: {HEADERS[index]!r}"))
    if not found:
        raise MatrixInputError(f"{sheet}!A1: " +
                               ("工作表不符合通讯矩阵模板" if zh else "No communication matrix header"))
    missing = [HEADERS[i].replace("\n", " / ") for i in range(len(HEADERS)) if i not in found]
    if missing:
        raise MatrixInputError(f"{sheet}!A1: " +
                               (("缺少表头：" if zh else "Missing headers: ") + ", ".join(missing)))
    return tuple(found[i] for i in range(len(HEADERS))), start_byte


def _sheet_columns(ws, zh=False):
    header = next(ws.iter_rows(min_row=1, max_row=1, values_only=True), ())
    return _column_map(header, ws.title, zh)


def inspect_sheets(path: str | Path) -> list[dict]:
    """Use the same compatibility rules as import_matrix."""
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        result = []
        for ws in wb.worksheets:
            try:
                _sheet_columns(ws)
                compatible = True
            except MatrixInputError:
                compatible = False
            result.append({"name": ws.title, "compatible": compatible})
        return result
    finally:
        wb.close()


def _zh(lang):
    return lang == "zh" or os.environ.get("MAPCAN_UI_LANG", "").lower().startswith("zh")


def _location(sheet, number, row, frame, zh, columns=None):
    def at(*cols):
        cells = ", ".join(f"{get_column_letter((columns[col] if columns is not None else col) + 1)}{number}" for col in cols)
        location = f"{sheet}!{cells or number}"
        label = " / ".join(str(x) for x in (frame, row[7] if not row[0] or row[13] is not None else None) if x)
        fields = " / ".join(HEADERS[col].split("\n")[-1 if zh else 0] for col in cols)
        return f"{location} [{label}]" + (f" ({fields})" if fields else "")
    return at


def _read_cell(row, col, parse, loc, zh, *args):
    try:
        return parse(row[col], *args)
    except (ValueError, TypeError, OverflowError) as exc:
        detail = f"无法解析单元格值 {row[col]!r}，请检查数值格式" if zh else f"Cannot parse cell value {row[col]!r}"
        raise MatrixInputError(f"{loc(col)}: {detail}") from exc


def _native_message(d, locations, zh):
    node = tuple(d.node)
    for n in range(len(node), 1, -1):
        if node[:n] in locations:
            loc, row, signal = locations[node[:n]]
            field = node[n] if n < len(node) else ""
            if n == 2:
                return f"{loc()}: {d.message} [{d.code}]"
            columns = {"name": (7,) if signal else (0,), "title": (7,) if signal else (0,),
                       "description": (8,) if signal else (7,), "id": (2,), "pgn": (2,), "priority": (2,),
                       "destination": (2,), "extended": (1, 2), "length": (6,), "cycle_ms": (5,),
                       "trigger": (4,), "start_bit": (10,), "byte": (10,), "bit": (10,),
                       "bit_length": (13,), "byte_order": (9,), "representation": (14,),
                       "factor": (15,), "offset": (16,), "min": (17,), "max": (18,),
                       "initial": (21,), "unit": (25,), "values": (26,), "comment": (27,)}
            cols = columns.get(field, ())
            if field == "invalid_raw":
                cols = tuple(i for i in (22, 23) if row[i] not in (None, "")) or (22, 23)
                if d.code == "invalid-in-range":
                    msg = (f"无效值/错误值（{', '.join(str(row[i]) for i in cols)}）与正常物理范围 "
                           f"{row[17]}～{row[18]} 重叠；请检查上述单元格的定义。"
                           if zh else d.message)
                    return f"{loc(*cols, 17, 18)}: {msg} [{d.code}]"
                if d.code == "invalid-overflow" and zh:
                    return f"{loc(*cols, 13)}: 无效值/错误值超出 {row[13]} bit 的编码范围。 [{d.code}]"
            return f"{loc(*cols)}: {d.message} [{d.code}]"
    return f"{d.path or 'YAML'}: {d.message} [{d.code}]"


def _read_signal(row, used, loc, warnings, motorola, zh, use_enum):
    original = _string(row[7])
    name = _name(original, used, "Signal")
    start, length = (_read_cell(row, i, _int, loc, zh) for i in (10, 13))
    order = _string(row[9]).lower()
    if order not in ("intel", "motorola"):
        raise MatrixInputError(f"{loc(9)}: " + ("字节序必须为 Intel 或 Motorola" if zh else "Byte Order must be Intel or Motorola"))
    if start < 0 or not 1 <= length <= 64:
        raise MatrixInputError(f"{loc(10, 13)}: " + ("起始位不能为负，位长度须为 1～64" if zh else "Unsupported start bit or bit length"))
    big = order == "motorola"
    start = bits.lsb_from_msb(start, length) if big and motorola == "msb" else start
    kind = _string(row[14]).lower()
    representations = {"": "unsigned", "unsigned": "unsigned", "uint": "unsigned", "无符号": "unsigned",
                       "signed": "twos_complement", "int": "twos_complement", "有符号": "twos_complement",
                       "float": "float", "double": "float", "浮点": "float"}
    if kind not in representations:
        raise MatrixInputError(f"{loc(14)}: " + (f"不支持的数据类型 {row[14]!r}" if zh else f"Unsupported Data Type {row[14]!r}"))
    rep = representations[kind]
    if rep == "float":
        raise MatrixInputError(f"{loc(14, 21)}: " + ("暂不支持 IEEE 754 浮点信号及其十六进制初始值" if zh else "IEEE 754 signals are not supported yet"))
    factor, offset = _read_cell(row, 15, _float, loc, zh, 1), _read_cell(row, 16, _float, loc, zh, 0)
    if factor == 0:
        raise MatrixInputError(f"{loc(15)}: " + ("精度不能为 0" if zh else "Zero resolution"))
    s = {"name": name, "title": original, "encoding": "number", "start_bit": start, "bit_length": length,
         "byte_order": "big_endian" if big else "little_endian", "representation": rep,
         "factor": factor, "offset": offset}
    if row[8] is not None:
        s["description"] = _string(row[8])
    if row[25] is not None:
        s["unit"] = _string(row[25])
    meta = {}
    for index, key in ((11, "SPN"), (12, "signal_send_type"), (24, "inactive_raw")):
        if row[index] not in (None, ""):
            meta[key] = row[index]
    if meta:
        warnings.append(f"{loc(*(i for i in (11, 12, 24) if row[i] not in (None, '')))}: " +
                        ("模板专用字段已保留在备注中" if zh else "Excel-only fields retained in remarks"))
    low, high = bits.raw_range(length, rep == "twos_complement")
    physical = sorted((low * factor + offset, high * factor + offset))
    for index, key in ((17, "min"), (18, "max")):
        value = _read_cell(row, index, _float, loc, zh)
        if value is not None:
            if physical[0] <= value <= physical[1]:
                s[key] = value
            else:
                meta["source_" + key] = value
                warnings.append(f"{loc(index)}: " + (f"填写值 {value:g} 超出 {length} bit 可表示的物理范围 "
                                f"{physical[0]:g}～{physical[1]:g}（精度={factor:g}，偏移量={offset:g}）。"
                                f"请检查 {loc(13, 15, 16)} 的定义；原值保留在备注中。" if zh else
                                f"{key}={value:g} outside representable range {physical[0]:g}..{physical[1]:g}; original retained in remarks"))
    if s.get("min", physical[0]) > s.get("max", physical[1]):
        raise MatrixInputError(f"{loc(17, 18)}: " + ("物理最小值大于最大值" if zh else "Minimum exceeds maximum"))
    for index, key in ((19, "raw_min"), (20, "raw_max")):
        if row[index] not in (None, ""):
            raw = _read_cell(row, index, _int, loc, zh)
            if not low <= raw <= high:
                warnings.append(f"{loc(index)}: " + (f"填写值 {raw} 超出 {length} bit 原始值范围 {low}～{high}" if zh else f"{key}={raw} outside representable range {low}..{high}"))
            meta[key] = raw
    raw_init = row[21]
    if raw_init not in (None, ""):
        raw = _read_cell(row, 21, _int, loc, zh)
        if rep == "twos_complement" and 0 <= raw < (1 << length) and raw > high:
            raw -= 1 << length
        if not low <= raw <= high:
            raise MatrixInputError(f"{loc(21)}: " + (f"初始值超出原始值范围 {low}～{high}" if zh else "Initial value outside raw range"))
        s["initial"] = raw * factor + offset
    invalid = {}
    for index, key in ((22, "not_available"), (23, "error")):
        if (raw := _read_cell(row, index, _raw, loc, zh)) is not None:
            invalid[key] = raw
    if invalid:
        s["invalid_raw"] = invalid
    value_desc = _string(row[26])
    if value_desc:
        choices = _choices(value_desc, int(high)) if use_enum and rep == "unsigned" and factor == 1 and offset == 0 else {}
        if choices and not s.get("unit") and not invalid and ("initial" not in s or s["initial"] in choices):
            s["encoding"] = "enum"
            s["values"] = choices
            for k in ("min", "max"):
                if k in s and s[k] != (physical[0] if k == "min" else physical[1]):
                    meta["source_" + k] = s[k]
            for k in ("factor", "offset", "representation", "min", "max"):
                s.pop(k, None)
        else:
            meta["value_description"] = value_desc
    note = _comment(_string(row[27]), meta)
    if note:
        s["comment"] = note
    return s


def import_matrix(path: str | Path, title: str | None = None, lang: str = "zh",
                  motorola: str = "msb", sheets: list[str] | None = None,
                  *, auto_create_nodes: bool = False, use_enum: bool = False) -> tuple[str, list[str]]:
    """Read one bus per sheet. Ignore D; derive J1939 fields from extended IDs in C."""
    if motorola not in ("msb", "lsb"):
        raise ValueError("Motorola convention must be msb or lsb")
    path = Path(path)
    warnings: list[str] = []
    buses, bus_names = [], set()
    origins = {}
    zh = _zh(lang)
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        if sheets is None:
            if len(wb.worksheets) != 1:
                raise ValueError("请选择要导入的工作表" if zh else "Select worksheets explicitly for a multi-sheet workbook")
            sheets = [wb.worksheets[0].title]
        if not sheets or len(sheets) != len(set(sheets)) or any(s not in wb.sheetnames for s in sheets):
            raise ValueError("工作表选择为空、重复或不存在" if zh else "Empty, duplicate or unknown sheet selection")
        for ws in wb.worksheets:
            if ws.title not in sheets:
                continue
            columns, start_byte = _sheet_columns(ws, zh)
            rows = ws.iter_rows(min_row=2, max_col=max(*columns, start_byte if start_byte is not None else 0) + 1,
                                values_only=True)
            header = HEADERS
            bus = {"name": _name(ws.title, bus_names, "CAN"), "title": ws.title, "protocol": "can",
                   "devices": [], "frames": []}
            frame_names, frame_ids = set(), set()
            current, signal_names = None, set()

            for i, physical_row in enumerate(rows, 2):
                row = tuple(physical_row[col] for col in columns)
                loc = _location(ws.title, i, row, _string(row[0]) or (current or {}).get("title"), zh, columns)
                where = loc()
                if not any(x not in (None, "") for col, x in enumerate(row) if col != 3):
                    continue
                try:
                    if row[0] not in (None, ""):
                        name = _name(row[0], frame_names, "Frame")
                        can_id, length = (_read_cell(row, col, _int, loc, zh) for col in (2, 6))
                        if not 0 <= can_id <= 0x1FFFFFFF or can_id in frame_ids:
                            raise MatrixInputError(f"{loc(2)}: " + (f"CAN ID 无效或重复：{row[2]}" if zh else "Invalid or duplicate CAN ID"))
                        if length not in (*range(9), 12, 16, 20, 24, 32, 48, 64):
                            raise MatrixInputError(f"{loc(6)}: " + (f"CAN/CAN FD 报文长度无效：{length}" if zh else "Invalid CAN/CAN FD data length"))
                        frame_ids.add(can_id)
                        if length > 8:
                            bus["fd"] = True
                        current = {"name": name, "title": _string(row[0]), "id": can_id,
                                   "extended": can_id > 0x7FF or _string(row[1]).casefold() == "extended",
                                   "length": length, "signals": []}
                        if row[5] not in (None, ""):
                            current["cycle_ms"] = _read_cell(row, 5, _int, loc, zh)
                        send = _string(row[4]).casefold().replace(" ", "")
                        if send in ("event", "spontaneous", "cyclicandspontaneous", "cycleandevent"):
                            current["trigger"] = "event"
                        elif send in ("onrequest", "request"):
                            current["trigger"] = "on_request"
                        elif send not in ("", "cycle", "cyclic"):
                            warnings.append(f"{loc(4)}: " + (f"暂不支持发送类型 {row[4]!r}，原值保留在备注" if zh else f"Send type not directly supported: {row[4]}"))
                        meta = {k: row[j] for j, k in ((1, "message_type"), (4, "message_send_type"),
                                (28, "fast_cycle"), (29, "repetitions"), (30, "delay"))
                                if row[j] not in (None, "")}
                        if row[7] not in (None, "") and row[13] in (None, ""):
                            current["description"] = _string(row[7])
                        note = _comment(_string(row[27]), meta)
                        if note:
                            current["comment"] = note
                        bus["frames"].append(current)
                        origins[id(current)] = (loc, row, False)
                        signal_names = set()
                    if row[7] not in (None, "") and (row[0] in (None, "") or row[13] not in (None, "")):
                        if current is None:
                            raise MatrixInputError(f"{loc(7)}: " + ("信号行之前缺少报文行" if zh else "Signal precedes its message row"))
                        signal = _read_signal(row, signal_names, loc, warnings, motorola, zh, use_enum)
                        if start_byte is not None and physical_row[start_byte] not in (None, ""):
                            byte = physical_row[start_byte]
                            where_byte = f"{ws.title}!{get_column_letter(start_byte + 1)}{i}"
                            try:
                                matches = _int(byte) == _int(row[10]) // 8
                            except (TypeError, ValueError, OverflowError):
                                matches = False
                            if not matches:
                                warnings.append(f"{where_byte}, {loc(10)}: " +
                                                (f"起始字节 {byte!r} 与绝对起始位不一致，采用 Start Bit。"
                                                 if zh else f"Start Byte {byte!r} disagrees with absolute Start Bit; Start Bit is used."))
                        origins[id(signal)] = (loc, row, True)
                        current["signals"].append(signal)
                    elif row[0] in (None, ""):
                        raise MatrixInputError(f"{loc()}: " + ("无法识别非空行，请检查报文或信号名称" if zh else "Unrecognized nonempty row"))
                except MatrixInputError:
                    raise
                except (TypeError, ValueError, OverflowError) as e:
                    raise ValueError(f"{where}: {e}") from e
            if frame_ids:
                origins[id(bus)] = (_location(ws.title, 1, (None,) * 31, ws.title, zh, columns), header, False)
                # A sheet containing only extended frames is treated as J1939.
                # Mixed and standard-ID sheets retain explicit CAN IDs, avoiding
                # any forced J1939 interpretation of standard frames.
                if all(f["extended"] for f in bus["frames"]):
                    bus["protocol"] = "j1939"
                    owners = {}
                    external = []
                    for frame in bus["frames"]:
                        priority, pgn, sa, da = j1939_decode(frame["id"])
                        frame["pgn"] = pgn
                        frame["priority"] = priority
                        if da is not None:
                            frame["destination"] = da
                        if not auto_create_nodes:
                            # Keep explicit ID and decoded J1939 properties on the bus.
                            external.append(frame)
                        elif sa <= 253:
                            if sa not in owners:
                                name = f"ECU_{sa:02X}"
                                owners[sa] = {"name": name, "title": name, "address": sa, "frames": []}
                            # Compute ID from the native J1939 fields; avoids stale
                            # explicit IDs after edits to PGN, priority or address.
                            del frame["id"]
                            owners[sa]["frames"].append(frame)
                        else:
                            # Reserved/null source addresses cannot be normal nodes.
                            # Keep the exact ID and still expose the derived PGN.
                            external.append(frame)
                            warnings.append(f"{origins[id(frame)][0](2)}: " +
                                            (f"源地址 0x{sa:02X} 为保留地址，保留显式 ID" if zh else f"Reserved source address 0x{sa:02X}; kept explicit ID"))
                    bus["devices"] = list(owners.values())
                    bus["frames"] = external
                else:
                    # Do not infer topology on ordinary CAN. Derive PGN on export
                    # directly from each extended ID, never from stored D values.
                    pass
                buses.append(bus)
            else:
                raise MatrixInputError(f"{ws.title}!{get_column_letter(columns[0] + 1)}2: " + ("未找到报文" if zh else "No messages found"))
    finally:
        wb.close()
    if not buses:
        raise ValueError("未找到通讯矩阵工作表" if zh else "No communication matrix sheets found")
    doc = {"mapcan": 2, "document": {"title": title or path.stem, "language": lang},
           "lint": {"signal_name": "any", "frame_name": "any", "device_name": "any", "value_name": "any"},
           "buses": buses}
    y = YAML()
    y.allow_unicode = True
    y.indent(mapping=2, sequence=4, offset=2)
    buf = io.StringIO()
    y.dump(doc, buf)
    source = buf.getvalue()
    locations = {}
    for bi, bus in enumerate(buses):
        bp = ("buses", bi)
        locations[bp] = origins[id(bus)]
        frame_lists = [(bp + ("frames",), bus["frames"])]
        frame_lists.extend((bp + ("devices", di, "frames"), dev["frames"])
                           for di, dev in enumerate(bus["devices"]))
        for prefix, frames in frame_lists:
            if len(prefix) > 3 and frames:
                locations[prefix[:-1]] = origins[id(frames[0])]
            for fi, frame in enumerate(frames):
                fp = prefix + (fi,)
                locations[fp] = origins[id(frame)]
                for si, signal in enumerate(frame["signals"]):
                    locations[fp + ("signals", si)] = origins[id(signal)]
    result, report = validate_text(source)
    if result.map is None or report.errors:
        raise ValueError("\n".join(_native_message(d, locations, zh) for d in report.diagnostics
                                   if d.level == "error") or "Invalid matrix")
    warnings.extend(_native_message(d, locations, zh) for d in report.diagnostics if d.level != "info")
    return source, warnings


def _hex(n):
    return None if n is None else hex(n).upper().replace("0X", "0x")


def _raw_text(value):
    if value is None:
        return None
    if isinstance(value, list):
        return ", ".join(_raw_text(v) for v in value)
    return _hex(value) if isinstance(value, int) else str(value)


def _write_row(ws, row, values, fill=None):
    edge = Side(style="thin", color="909090")
    for col, value in enumerate(values, 1):
        cell = ws.cell(row, col, value)
        if isinstance(value, str):
            cell.data_type = "s"  # Excel text, never a formula
        cell.font = Font(name="宋体" if col in (9, 27, 28) else "Arial",
                         size=11 if row == 1 or fill is None else 10,
                         bold=fill is not None, italic=fill is not None)
        cell.alignment = Alignment(horizontal="center" if row == 1 else "left", vertical="center", wrap_text=True)
        cell.border = Border(left=edge, right=edge, top=edge, bottom=edge)
        if fill:
            cell.fill = PatternFill("solid", fgColor=fill)


def export_matrix(cmap: MapCan, path: str | Path, lang: str | None = None,
                  motorola: str = "msb", *, append_timing: bool = False) -> Path:
    """Write the separate A:AE matrix. Unsupported layout types fail rather than silently flatten."""
    if motorola not in ("msb", "lsb"):
        raise ValueError("Motorola convention must be msb or lsb")
    lang = lang or cmap.lang
    wb = Workbook()
    wb.remove(wb.active)
    used = set()

    def tr(value):
        return text(value, lang, cmap.lang)

    for bus in cmap.buses:
        if bus.protocol not in ("can", "j1939"):
            raise ValueError("Only CAN/CAN FD and J1939 buses are supported in this matrix version")
        base = re.sub(r"[\[\]:*?/\\]", "_", bus.name)[:31] or "CAN"
        name = _name(base, used, "CAN")[:31]
        if name in wb.sheetnames:
            raise ValueError("Duplicate Excel sheet name")
        ws = wb.create_sheet(name)
        _write_row(ws, 1, HEADERS, "00B0F0")
        ws.row_dimensions[1].height = 101.4
        ws.freeze_panes = "H2"
        for i, width in enumerate(WIDTHS, 1):
            ws.column_dimensions[get_column_letter(i)].width = width
        row = 2
        for f in bus.all_frames():
            if f.can_id is None or f.length is None:
                raise ValueError(f"{f.name}: unresolved CAN ID or length")
            note, meta = _split_comment(tr(f.comment))
            pgn = _hex(j1939_decode(f.can_id)[1]) if f.extended else None
            send = ("CycleAndEvent" if f.cycle_ms and f.trigger == "event" else
                    "Cycle" if f.cycle_ms else "Event" if f.trigger == "event" else
                    "OnRequest" if f.trigger == "on_request" else None)
            values = [None] * 31
            values[:8] = [frame_export_name(tr(f.title) or f.name, f, append_timing), ("Extended" if f.extended and f.can_id <= 0x7FF else meta.get("message_type", "Normal")), _hex(f.can_id),
                          pgn, send or meta.get("message_send_type"), f.cycle_ms, f.length,
                          tr(f.description) or None]
            values[27:31] = [note or None, meta.get("fast_cycle"), meta.get("repetitions"), meta.get("delay")]
            _write_row(ws, row, values, "00B0F0")
            ws.row_dimensions[row].height = 26.4
            row += 1
            for s in f.signals:
                if s.encoding not in ("number", "enum") or s.mux is not None or s.multiplexer or s.source:
                    raise ValueError(f"{f.name}.{s.name}: signal layout is not representable in this matrix")
                if s.representation not in ("unsigned", "twos_complement"):
                    raise ValueError(f"{f.name}.{s.name}: unsupported number representation")
                note, sm = _split_comment(tr(s.comment))
                low, high = bits.raw_range(s.bit_length, s.signed, s.signed_code)
                physical = sorted((low * s.factor + s.offset, high * s.factor + s.offset))
                start = bits.msb_position(s.start_bit, s.bit_length, True) if s.byte_order == "big_endian" and motorola == "msb" else s.start_bit
                vals = "\n".join(f"{v}：{tr(ev.description) or ev.name}" for v, ev in enum_entries(s.values)) if isinstance(s.values, dict) else ""
                invalid = s.invalid_raw
                not_available = getattr(invalid, "not_available", invalid)
                error = getattr(invalid, "error", None)
                init = s.initial_raw
                if init is not None:
                    init = int(init) & ((1 << s.bit_length) - 1)
                cells = [None] * 31
                cells[7:28] = [
                    tr(s.title) or s.name, tr(s.description) or None, "Motorola" if s.byte_order == "big_endian" else "Intel",
                    start, s.spn if s.spn is not None else sm.get("SPN"), sm.get("signal_send_type"), s.bit_length,
                    "Signed" if s.signed else "Unsigned", s.factor, s.offset,
                    s.min if s.min is not None else physical[0], s.max if s.max is not None else physical[1],
                    _hex(sm.get("raw_min", low)), _hex(sm.get("raw_max", high)), _hex(init),
                    _raw_text(not_available), _raw_text(error), sm.get("inactive_raw"), s.unit,
                    vals or sm.get("value_description"), note or None,
                ]
                if "source_min" in sm or "source_max" in sm:
                    cells[27] = (note + "\n" if note else "") + "Original Excel physical limits retained as remarks: " + str(
                        {k: v for k, v in sm.items() if k in ("source_min", "source_max")})
                _write_row(ws, row, cells)
                longest = max((len(str(c or "")) for c in (cells[26], cells[27])), default=0)
                ws.row_dimensions[row].height = min(180, max(28.8, 14.4 * (longest // 45 + 1)))
                row += 1
        ws.auto_filter.ref = f"A1:AE{max(1, row - 1)}"
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(path)
    return path
