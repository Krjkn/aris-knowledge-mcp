import json
import os
import sqlite3
import unicodedata

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(BASE_DIR, "data", "aris_kb.db")
OUT_PATH = os.path.join(BASE_DIR, "data", "aris_knowledge_nodes.json")


def slugify(text):
    norm = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    out = "".join(c.lower() if c.isalnum() else "_" for c in norm)
    while "__" in out:
        out = out.replace("__", "_")
    return out.strip("_")


def extract_manual_connections(sections):
    edges = []
    seen_objects = {}

    for sec in sections:
        if sec["doc_slug"] != "manual-convenciones-v3":
            continue
        in_conn = False
        is_implicit = False
        for raw_line in sec["content"].splitlines():
            line = raw_line.strip()
            if "Especificación de conexiones empleadas (Implícitas" in line:
                is_implicit = True
            elif "Objeto Origen" in line and "Relación" in line and "Objeto Destino" in line:
                in_conn = True
                continue
            elif in_conn and line.startswith(("NOTA", "Asociaciones", "Nivel ", "Ejemplo ", "Taxonomía")):
                in_conn = False
                is_implicit = False
                continue

            if not in_conn:
                continue

            parts = [p.strip() for p in raw_line.split("\t") if p.strip()]
            if len(parts) != 3:
                continue

            src_name, rel_name, dst_name = parts
            src_key = slugify(src_name)
            dst_key = slugify(dst_name)
            if not src_key or not dst_key:
                continue

            seen_objects.setdefault(src_key, src_name)
            seen_objects.setdefault(dst_key, dst_name)

            edges.append({
                "source_id": f"obj:{src_key}",
                "target_id": f"obj:{dst_key}",
                "edge_type": "CAN_CONNECT",
                "relation": rel_name,
                "context_dimension": sec["dimension"],
                "context_subdimension": sec["subdimension"],
                "context_level": sec["level"],
                "page_num": sec["page_num"],
                "implicit": is_implicit,
            })

    return seen_objects, edges


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row

    documents = [dict(r) for r in conn.execute(
        "SELECT id, slug, title, version, doc_type, priority, page_count, source_file, created_at FROM documents ORDER BY priority DESC, id ASC"
    ).fetchall()]

    sections = [dict(r) for r in conn.execute(
        """SELECT s.id, d.slug AS doc_slug, s.page_num, s.dimension, s.subdimension, s.level, s.title, s.content
           FROM sections s JOIN documents d ON d.id = s.doc_id
           ORDER BY d.priority DESC, s.page_num ASC"""
    ).fetchall()]

    rules = [dict(r) for r in conn.execute(
        "SELECT id, category, code, name, description, metadata_json FROM structured_rules ORDER BY id ASC"
    ).fetchall()]
    conn.close()

    nodes = {}
    edges = []

    def add_node(node_id, node_type, name, props):
        if node_id not in nodes:
            nodes[node_id] = {
                "id": node_id,
                "type": node_type,
                "name": name,
                "properties": props,
            }

    # Document, Dimension, Subdimension, Level hierarchy nodes
    seen_hier_edges = set()
    for d in documents:
        add_node(f"doc:{d['slug']}", "Document", d["title"], {
            "slug": d["slug"],
            "version": d["version"],
            "doc_type": d["doc_type"],
            "priority": d["priority"],
            "page_count": d["page_count"],
        })

    for sec in sections:
        dim = sec["dimension"]
        sub = sec["subdimension"]
        lvl = sec["level"]
        dim_id = f"dim:{slugify(dim)}"
        sub_id = f"sub:{slugify(dim)}__{slugify(sub)}"

        add_node(dim_id, "Dimension", dim, {"doc_slug": sec["doc_slug"]})
        add_node(sub_id, "Subdimension", sub, {"dimension": dim, "doc_slug": sec["doc_slug"]})

        e1 = (f"doc:{sec['doc_slug']}", dim_id, "HAS_DIMENSION")
        if e1 not in seen_hier_edges:
            seen_hier_edges.add(e1)
            edges.append({
                "source_id": e1[0],
                "target_id": e1[1],
                "edge_type": e1[2],
                "relation": "contiene dimensión",
                "page_num": sec["page_num"],
            })

        e2 = (dim_id, sub_id, "HAS_SUBDIMENSION")
        if e2 not in seen_hier_edges:
            seen_hier_edges.add(e2)
            edges.append({
                "source_id": e2[0],
                "target_id": e2[1],
                "edge_type": e2[2],
                "relation": "contiene subdimensión",
                "page_num": sec["page_num"],
            })

        if lvl:
            lvl_id = f"lvl:{slugify(sub)}__{slugify(lvl)}"
            add_node(lvl_id, "Level", lvl, {"dimension": dim, "subdimension": sub, "page_num": sec["page_num"]})
            e3 = (sub_id, lvl_id, "HAS_LEVEL")
            if e3 not in seen_hier_edges:
                seen_hier_edges.add(e3)
                edges.append({
                    "source_id": e3[0],
                    "target_id": e3[1],
                    "edge_type": e3[2],
                    "relation": "desagrega en",
                    "page_num": sec["page_num"],
                })

    # ArisObject nodes + explicit CAN_CONNECT edges from Manual
    seen_objects, conn_edges = extract_manual_connections(sections)
    for obj_key, obj_name in seen_objects.items():
        add_node(f"obj:{obj_key}", "ArisObject", obj_name, {"canonical_key": obj_key})
    edges.extend(conn_edges)

    # Structured rules nodes from .amc & .act
    cxn_renames = {}
    for r in rules:
        if r["category"] == "rename_mapping" and r["code"].startswith("CXN_ACTIVE:"):
            cxn_num = r["code"].split(":", 1)[1]
            cxn_renames[cxn_num] = r["name"]

    for r in rules:
        cat = r["category"]
        meta = json.loads(r["metadata_json"] or "{}")
        if cat in ("model_type", "sat_attribute", "filter_model", "filter_object", "template_symbol"):
            node_id = f"rule:{cat}:{r['code']}"
            type_map = {
                "model_type": "ModelType",
                "sat_attribute": "SatAttribute",
                "filter_model": "FilterModel",
                "filter_object": "FilterObject",
                "template_symbol": "SymbolStyle",
            }
            add_node(node_id, type_map[cat], r["name"], {"code": r["code"], "description": r["description"], **meta})
            if cat == "filter_model":
                for cxn_num in meta.get("cxn_types", []):
                    cxn_label = cxn_renames.get(cxn_num, f"CxnBaseType {cxn_num}")
                    cxn_id = f"cxn_type:{cxn_num}"
                    add_node(cxn_id, "FilterConnection", cxn_label, {"cxn_base_type_num": cxn_num})
                    edges.append({
                        "source_id": node_id,
                        "target_id": cxn_id,
                        "edge_type": "ALLOWS_CXN",
                        "relation": f"permite conexión ({cxn_label})",
                    })

    payload = {
        "schema_version": "1.0.0",
        "project": "SAT AI Consolidemos - ARIS Knowledge Graph",
        "stats": {
            "documents": len(documents),
            "sections": len(sections),
            "nodes": len(nodes),
            "edges": len(edges),
            "structured_rules": len(rules),
        },
        "documents": documents,
        "sections": sections,
        "nodes": list(nodes.values()),
        "edges": edges,
        "structured_rules": rules,
    }

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    size_kb = os.path.getsize(OUT_PATH) / 1024
    print(f"Exported single KB file: {OUT_PATH} ({size_kb:.1f} KB)")
    print("Stats:", payload["stats"])


if __name__ == "__main__":
    main()
