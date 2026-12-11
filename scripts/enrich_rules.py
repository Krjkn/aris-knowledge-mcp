import argparse
import json
import os
import sqlite3
import xml.etree.ElementTree as ET

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DB_PATH = os.environ.get("ARIS_KB_SQLITE", os.path.join(BASE_DIR, "data", "aris_kb.db"))
DEFAULT_AMC_XML_PATH = os.environ.get(
    "ARIS_AMC_XML_PATH",
    os.path.join(BASE_DIR, "docs", "Filtro_SAT_AI_Consolidemos_V4_DECRYPTED.xml"),
)
DEFAULT_ACT_PATH = os.environ.get(
    "ARIS_ACT_PATH",
    os.path.join(BASE_DIR, "docs", "SAT AI Consolidemos_24112025.act"),
)

DB_PATH = DEFAULT_DB_PATH
AMC_XML_PATH = DEFAULT_AMC_XML_PATH
ACT_PATH = DEFAULT_ACT_PATH


def int_to_hex_color(val):
    try:
        n = int(val)
        if n < 0:
            return None
        # ARIS / Windows COLORREF is 0x00BBGGRR
        r = n & 0xFF
        g = (n >> 8) & 0xFF
        b = (n >> 16) & 0xFF
        return f"#{r:02X}{g:02X}{b:02X}"
    except Exception:
        return None


def main():
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()
    cur.execute("DELETE FROM structured_rules")
    cur.execute("INSERT INTO rules_fts(rules_fts) VALUES('rebuild')")

    rules = []

    if os.path.exists(AMC_XML_PATH):
        print("Parsing decrypted AMC filter...")
        tree = ET.parse(AMC_XML_PATH)
        root = tree.getroot()

        renames = {}
        me = root.find("MethodExtData")
        if me is not None:
            for r in me.findall("Rename"):
                kind = r.attrib.get("Kind", "")
                tnum = r.attrib.get("TypeNum", "")
                name = r.attrib.get("Name", "")
                locale = r.attrib.get("LocaleId", "")
                if locale in ("1034", "3082", "1033", "") and name:
                    renames[(kind, tnum)] = name
                    rules.append((
                        "rename_mapping",
                        f"{kind}:{tnum}",
                        name,
                        f"Renombramiento SAT en filtro .amc ({kind}, TypeNum {tnum}, Locale {locale}): {name}",
                        json.dumps({"kind": kind, "type_num": tnum, "locale": locale}, ensure_ascii=False),
                    ))

            for um in me.findall("UserModel"):
                tnum = um.attrib.get("NewModelTypeNum", "")
                ref = um.attrib.get("RefModelTypeNum", "")
                info = um.find("./InfoData/Info")
                name = info.attrib.get("Name", f"UserModel {tnum}") if info is not None else f"UserModel {tnum}"
                guid_el = um.find("Guid")
                guid = guid_el.text.strip() if guid_el is not None and guid_el.text else ""
                rules.append((
                    "model_type",
                    tnum,
                    name,
                    f"Modelo personalizado SAT AI (NewModelTypeNum={tnum}, basado en RefModelTypeNum={ref})",
                    json.dumps({"ref_model_type_num": ref, "guid": guid}, ensure_ascii=False),
                ))

            for ua in me.findall("UserAttr"):
                tnum = ua.attrib.get("NewAttrTypeNum", "")
                ref = ua.attrib.get("RefAttrTypeNum", "")
                grp = ua.attrib.get("GroupTypeNum", "")
                info = ua.find("./InfoData/Info")
                name = info.attrib.get("Name", f"UserAttr {tnum}") if info is not None else f"UserAttr {tnum}"
                guid_el = ua.find("Guid")
                guid = guid_el.text.strip() if guid_el is not None and guid_el.text else ""
                rules.append((
                    "sat_attribute",
                    tnum,
                    name,
                    f"Atributo personalizado SAT AI (NewAttrTypeNum={tnum}, RefAttrTypeNum={ref}, GroupTypeNum={grp})",
                    json.dumps({"ref_attr_type_num": ref, "group_type_num": grp, "guid": guid}, ensure_ascii=False),
                ))

        fd = root.find("FilterData")
        if fd is not None:
            ml = fd.find("ModelList")
            if ml is not None:
                for m in ml.findall("Model"):
                    mnum = m.attrib.get("ModelTypeNum", "")
                    syms_el = m.find("Symbols")
                    syms = syms_el.text.strip().split() if syms_el is not None and syms_el.text else []
                    cxns = [c.attrib.get("CxnBaseTypeNum", "") for c in m.findall("CxnOcc")]
                    name = renames.get(("MODEL", mnum), f"ModelType {mnum}")
                    rules.append((
                        "filter_model",
                        mnum,
                        name,
                        f"Modelo permitido en filtro SAT (.amc) TypeNum={mnum} con {len(syms)} símbolos y {len(cxns)} tipos de conexión.",
                        json.dumps({"symbols_count": len(syms), "symbols_sample": syms[:25], "cxn_types": cxns}, ensure_ascii=False),
                    ))

            ol = fd.find("ObjectList")
            if ol is not None:
                for o in ol.findall("Object"):
                    onum = o.attrib.get("ObjTypeNum", "")
                    attrs_el = o.find("Attributes")
                    attrs = attrs_el.text.strip().split() if attrs_el is not None and attrs_el.text else []
                    name = renames.get(("OBJECT", onum), f"ObjectType {onum}")
                    rules.append((
                        "filter_object",
                        onum,
                        name,
                        f"Objeto permitido en filtro SAT (.amc) ObjTypeNum={onum} con {len(attrs)} atributos habilitados.",
                        json.dumps({"attributes_count": len(attrs), "attributes_sample": attrs[:30]}, ensure_ascii=False),
                    ))

    if os.path.exists(ACT_PATH):
        print("Parsing ACT visual template...")
        tree = ET.parse(ACT_PATH)
        root = tree.getroot()
        syms = root.findall("./TemplateData/Symbols/Symbol")
        for s in syms:
            snum = s.attrib.get("SymbolNum", "")
            sg = s.find("SymbolGraphics")
            if sg is not None:
                fill1 = int_to_hex_color(sg.attrib.get("FillColor"))
                fill2 = int_to_hex_color(sg.attrib.get("FillColor2"))
                border = int_to_hex_color(sg.attrib.get("BorderColor"))
                meta = {
                    "fill_color": fill1,
                    "fill_color_2": fill2,
                    "border_color": border,
                    "border_width": sg.attrib.get("BorderWidth"),
                    "size_x": sg.attrib.get("SizeX"),
                    "size_y": sg.attrib.get("SizeY"),
                    "brush_type": sg.attrib.get("BrushType"),
                }
                rules.append((
                    "template_symbol",
                    snum,
                    f"SymbolStyle {snum}",
                    f"Estilo visual en plantilla .act para SymbolNum={snum}: Fill={fill1}, Border={border}, Size={meta['size_x']}x{meta['size_y']}",
                    json.dumps(meta, ensure_ascii=False),
                ))

    cur.executemany(
        "INSERT INTO structured_rules (category, code, name, description, metadata_json) VALUES (?, ?, ?, ?, ?)",
        rules,
    )
    conn.commit()
    print(f"Inserted {len(rules)} structured rules into {DB_PATH}")
    conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Enrich ARIS KB SQLite with .amc XML and .act template rules")
    parser.add_argument("--db", default=DEFAULT_DB_PATH, help="Path to aris_kb.db")
    parser.add_argument("--amc", default=DEFAULT_AMC_XML_PATH, help="Path to decrypted .amc XML file")
    parser.add_argument("--act", default=DEFAULT_ACT_PATH, help="Path to .act template file")
    args = parser.parse_args()
    DB_PATH = args.db
    AMC_XML_PATH = args.amc
    ACT_PATH = args.act
    main()
