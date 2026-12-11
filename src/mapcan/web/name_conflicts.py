"""Find the written enum names behind effective name-inconsistent occurrences."""

from ..validate import IDENT_RE, _norm, value_name_conflicts


def _at(data, path):
    try:
        for key in path:
            data = data[key]
        return data
    except (KeyError, IndexError, TypeError):
        return None


def _entry_path(data, table_path, value, name):
    """Return an exact writable leaf, not a consumer reference or a guessed key."""
    table = _at(data, table_path)
    if not isinstance(table, dict):
        return None
    keys = []
    for key in table:
        if isinstance(key, bool):
            continue
        try:
            number = int(key, 16 if key.lower().startswith(("0x", "-0x", "+0x")) else 10) if isinstance(key, str) else key
        except ValueError:
            continue
        if number == value:
            keys.append(key)
    if len(keys) != 1 or not isinstance(keys[0], (str, int)):
        return None
    key = keys[0]
    entry = table[key]
    if isinstance(entry, str) and entry == name:
        return (*table_path, key)
    if isinstance(entry, dict) and entry.get("name") == name:
        return (*table_path, key, "name")
    return None


def _source_path(data, cmap, path, name):
    value = path[-1]
    written = _at(data, path[:-1])
    if isinstance(written, dict):
        return _entry_path(data, path[:-1], value, name)
    if not isinstance(written, str):
        return None
    if not written.startswith("structure:"):
        return _entry_path(data, ("value_tables", written), value, name)
    structure = written[len("structure:"):]
    bp = path[:2]
    bus = cmap.buses[bp[1]]
    base = bus.structures.get(structure)
    if base is not None and not base.enabled:
        base = None
    locked = set(base.locked) if base else set()
    owner = path[:4] if path[2:3] == ("devices",) else bp
    own = bus.devices[owner[3]].structures.get(structure) if len(owner) == 4 else None
    if own and own.enabled and value not in locked and value not in own.excluded and value in own.values:
        return _entry_path(data, (*owner, "structures", structure, "values"), value, name)
    if base and value in base.values and (value in locked or not own or (own.enabled and value not in own.excluded)):
        return _entry_path(data, (*bp, "structures", structure, "values"), value, name)
    return None


def _label(data, path):
    names = []
    for i in range(2, len(path), 2):
        node = _at(data, path[:i])
        if isinstance(node, dict) and isinstance(node.get("name"), str):
            names.append(node["name"])
    return " / ".join(names) or ".".join(map(str, path[:-2]))


def _source_label(data, path):
    if path[0] == "value_tables":
        return "value_tables / " + str(path[1])
    if "structures" in path:
        i = path.index("structures")
        return _label(data, (*path[:i], "values", 0)) + " / structures / " + str(path[i + 1])
    return _label(data, path if path[-1] != "name" else path[:-1])


def name_conflict_details(cmap, data, src, relative):
    """One compact group per normalized spelling; source entries deduplicated by YAML path."""
    groups = []
    for key, names in value_name_conflicts(cmap).items():
        sources = {}
        variants = []
        missing = 0
        consumers = {}
        for name, paths in names.items():
            occurrences = []
            for path in paths:
                source_path = _source_path(data, cmap, path, name)
                source_id = None
                if source_path is None:
                    missing += 1
                else:
                    if source_path not in sources:
                        file, _local = src.origin(source_path)
                        # SourceMap normalizes numeric value keys for line lookup.
                        pos = source_path
                        if pos not in src.positions:
                            value_index = -2 if pos[-1] == "name" else -1
                            pos = tuple(path[-1] if i == len(pos) + value_index else part for i, part in enumerate(pos))
                        line, _col = src.positions.get(pos) or src.locate(pos)
                        # Large integer keys must survive JSON/JS without rounding. A decimal
                        # string is accepted by the YAML editor's key resolver.
                        edit_path = [str(p) if isinstance(p, int) and abs(p) > 2**53 - 1 else p for p in source_path]
                        sources[source_path] = {
                            "id": str(len(sources)), "name": name, "node": edit_path,
                            "label": _source_label(data, source_path), "value": str(path[-1]),
                            "file": relative(file) if file and file != src.file else None, "line": line,
                        }
                    source_id = sources[source_path]["id"]
                occurrences.append({"node": list(path), "label": _label(data, path),
                                    "value": str(path[-1]), "source_id": source_id})
                consumers.setdefault(path[:-1], set()).add((path[-1], name))
            variants.append({"name": name, "valid": bool(IDENT_RE.fullmatch(name)), "occurrences": occurrences})
        # Unifying two different spellings within one effective table would create a duplicate enum name.
        duplicate = any(len({v for v, _ in entries}) > 1 and len({n for _, n in entries}) > 1
                        for entries in consumers.values())
        # Also protect the written table if per-node exclusions hide the collision
        # from every currently resolved consumer.
        tables = {}
        for path, source in sources.items():
            table = path[:-2] if path[-1] == "name" else path[:-1]
            tables.setdefault(table, set()).add(source["name"])
        for table, active_names in tables.items():
            written = _at(data, table)
            if not isinstance(written, dict):
                continue
            all_names = [entry if isinstance(entry, str) else entry.get("name") if isinstance(entry, dict) else None
                         for entry in written.values()]
            equivalent = [name for name in all_names if isinstance(name, str) and _norm(name) == key]
            # Check all written entries, including values excluded by every consuming node.
            # Conservatively block the group rather than create a duplicate in a hidden table.
            if len(equivalent) > 1 and len(set(equivalent)) > 1 and active_names.intersection(equivalent):
                duplicate = True
                break
        groups.append({"key": key, "preferred": next(iter(names)), "variants": variants,
                       "sources": list(sources.values()), "unresolved": missing, "duplicate": duplicate})
    return groups
