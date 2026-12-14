#!/usr/bin/env python3
"""
Cruzamento CNPJ (SemSite — detector de sites ruins, Fase 3).

Anexa aos leads da varredura (branch `audit`) o CNPJ oficial dos dados abertos da
Receita Federal: situação cadastral (ATIVA/BAIXADA/...) e natureza jurídica
(administração pública = governo, sai do feed com 100% de precisão).

Entrada:
  - leads: cities/<ibge>.json.gz da branch `audit` deste repositório
  - Receita: /tmp/cnpj/Empresas*.zip e Estabelecimentos*.zip (download no workflow)

Saída: <out>/<ibge>.json.gz por cidade: { "<leadId>": {cnpj, sit, nat, desde, match} }
e <out>/manifest.json com os totais. Publicado na branch órfã `cnpj-cross`.

Pareamento (nunca chuta CNPJ errado):
  1. exato: nome normalizado do lead == nome fantasia OU razão social, na mesma cidade
     (o id da cidade da base JÁ É o código IBGE usado pela Receita);
  2. fuzzy conservador: mesmo primeiro token + distância de edição <= 1;
  3. empate ambíguo (dois CNPJs diferentes pro mesmo lead) -> descartado.
"""

import gzip
import json
import re
import sys
import unicodedata
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import duckdb

AUDIT_BASE = "https://raw.githubusercontent.com/mv1rcus/overture-br-municipios/audit/"
MANIFEST_URL = "https://raw.githubusercontent.com/mv1rcus/overture-br-municipios/main/data/manifest.json"
CNPJ_DIR = Path("/tmp/cnpj")
OUT = Path(sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else "/tmp/cnpj-cross")
ONLY_CITIES = set(sys.argv[sys.argv.index("--cities") + 1].split(",")) if "--cities" in sys.argv else None

SITUACAO = {"01": "N", "02": "A", "03": "S", "04": "I", "08": "B"}

SUFFIX_RE = re.compile(r"\b(ltda|ltd|me|mei|mepp|epp|eireli|sa|ss|slu|scc|spe|sc|cia)\b")
NON_ALNUM_RE = re.compile(r"[^a-z0-9 ]+")
SPACES_RE = re.compile(r"\s+")


def norm_py(t: str) -> str:
    """Normalização em Python para os leads (acentos, pontuação, sufixos societários)."""
    t = unicodedata.normalize("NFD", t or "")
    t = "".join(c for c in t if not unicodedata.combining(c)).lower()
    t = NON_ALNUM_RE.sub(" ", t)
    t = SPACES_RE.sub(" ", t).strip()
    t = SUFFIX_RE.sub(" ", t)
    return SPACES_RE.sub(" ", t).strip()


def norm_sql(col: str) -> str:
    """Mesma normalização em SQL (acentos mais comuns; pontuação vira espaço)."""
    accents = ["á", "à", "â", "ã", "ä", "é", "ê", "ë", "í", "î", "ï", "ó", "ô", "õ", "ö", "ú", "û", "ü", "ç"]
    plain = ["a", "a", "a", "a", "a", "e", "e", "e", "i", "i", "i", "o", "o", "o", "o", "u", "u", "u", "c"]
    expr = f"lower({col})"
    for a, p in zip(accents, plain):
        expr = f"replace({expr},'{a}','{p}')"
    expr = f"regexp_replace({expr}, '[^a-z0-9 ]', ' ', 'g')"
    expr = f"regexp_replace({expr}, '\\s+', ' ', 'g')"
    expr = f"regexp_replace({expr}, '\\b(ltda|ltd|me|mei|mepp|epp|eireli|sa|ss|slu|scc|spe|sc|cia)\\b', ' ', 'g')"
    expr = f"trim(regexp_replace({expr}, '\\s+', ' ', 'g'))"
    return expr


def get_json(url):
    with urllib.request.urlopen(url, timeout=120) as r:
        return json.load(r)


def unzip_csv(zip_path: Path, work: Path) -> Path:
    """Extrai o CSV do zip da Receita e converte latin1 -> utf8."""
    with zipfile.ZipFile(zip_path) as z:
        names = [n for n in z.namelist() if not n.endswith("/")]
        if len(names) != 1:
            raise RuntimeError(f"{zip_path.name}: esperado 1 arquivo, veio {names}")
        raw = work / (zip_path.stem + ".csv")
        with z.open(names[0]) as src, open(raw, "wb") as dst:
            dst.write(src.read().decode("latin1").encode("utf8"))
    return raw


def load_leads(con):
    """Leads com site da varredura (branch audit)."""
    manifest = get_json(MANIFEST_URL)
    rows = []
    cities = [cid for cid in manifest["cities"] if manifest["cities"][cid]["count"] > 0]
    if ONLY_CITIES:
        cities = [c for c in cities if c in ONLY_CITIES]
    skipped = 0
    for i, cid in enumerate(cities):
        try:
            with urllib.request.urlopen(f"{AUDIT_BASE}cities/{cid}.json.gz", timeout=60) as r:
                city = json.load(gzip.GzipFile(fileobj=r))
        except Exception:
            skipped += 1
            continue
        for lead in city["leads"]:
            n = norm_py(lead["n"])
            if n:
                rows.append((lead["id"], cid, n))
        if (i + 1) % 500 == 0:
            print(f"leads: {i + 1}/{len(cities)} cidades, {len(rows)} leads", flush=True)
    print(f"leads: {len(rows)} carregados ({skipped} cidades sem varredura ainda)", flush=True)
    con.execute("CREATE TABLE leads (lead_id VARCHAR, city VARCHAR, name_norm VARCHAR)")
    con.executemany("INSERT INTO leads VALUES (?, ?, ?)", rows)
    con.execute("CREATE INDEX leads_city ON leads(city)")
    return len(rows)


def load_empresas(con):
    con.execute("""CREATE TABLE emp (
      cnpj_basico VARCHAR, razao VARCHAR, natureza VARCHAR,
      qualificacao VARCHAR, capital VARCHAR, porte VARCHAR, ente VARCHAR)""")
    zips = sorted(CNPJ_DIR.glob("Empresas*.zip"))
    if not zips:
        raise RuntimeError("nenhum Empresas*.zip em /tmp/cnpj")
    work = Path("/tmp/cnpj-work")
    work.mkdir(exist_ok=True)
    for z in zips:
        csv_path = unzip_csv(z, work)
        con.execute(f"COPY emp FROM '{csv_path}' (delimiter ';', header false, quote '\"', null_padding true)")
        csv_path.unlink()
        print(f"empresas: {z.name} carregado", flush=True)
    con.execute(f"""CREATE TABLE emp2 AS
      SELECT cnpj_basico, {norm_sql('razao')} AS razao_norm, natureza FROM emp""")
    con.execute("CREATE INDEX emp2_cnpj ON emp2(cnpj_basico)")
    con.execute("DROP TABLE emp")
    print("empresas: normalizado", flush=True)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect()
    con.execute("SET memory_limit='6GB'; SET temp_directory='/tmp/duckdb-spill';")
    total_leads = load_leads(con)
    if total_leads == 0:
        raise RuntimeError("sem leads para cruzar (varredura ainda não publicou?)")
    load_empresas(con)
    con.execute("""CREATE TABLE matches (
      lead_id VARCHAR, cnpj VARCHAR, sit VARCHAR, nat VARCHAR, desde VARCHAR, match VARCHAR)""")
    # Candidatos normalizados da Receita, acumulados de todos os zips (fuzzy roda no final).
    con.execute("""CREATE TABLE estnorm (
      municipio VARCHAR, cnpj VARCHAR, fantasia_norm VARCHAR, situacao VARCHAR, data_inicio VARCHAR)""")

    work = Path("/tmp/cnpj-work")
    work.mkdir(exist_ok=True)
    est_zips = sorted(CNPJ_DIR.glob("Estabelecimentos*.zip"))
    if not est_zips:
        raise RuntimeError("nenhum Estabelecimentos*.zip em /tmp/cnpj")
    for z in est_zips:
        csv_path = unzip_csv(z, work)
        # Layout Estabelecimentos: 0 cnpj_basico, 1 ordem, 2 dv, 3 matriz, 4 fantasia,
        # 5 situacao, 6 data_situacao, 7 motivo, 8 cidade_exterior, 9 pais, 10 data_inicio,
        # 11 cnae, ..., 19 uf, 20 municipio, ..., 27 email, ...
        con.execute(f"""CREATE OR REPLACE TABLE est AS
          SELECT column0 AS cnpj_basico, column1 AS ordem, column2 AS dv, column4 AS fantasia,
                 column5 AS situacao, column10 AS data_inicio, column20 AS municipio
          FROM read_csv('{csv_path}', delim=';', header=false, quote='"', null_padding=true, columns={{
            column0:'VARCHAR',column1:'VARCHAR',column2:'VARCHAR',column3:'VARCHAR',column4:'VARCHAR',
            column5:'VARCHAR',column6:'VARCHAR',column7:'VARCHAR',column8:'VARCHAR',column9:'VARCHAR',
            column10:'VARCHAR',column11:'VARCHAR',column12:'VARCHAR',column13:'VARCHAR',column14:'VARCHAR',
            column15:'VARCHAR',column16:'VARCHAR',column17:'VARCHAR',column18:'VARCHAR',column19:'VARCHAR',
            column20:'VARCHAR',column21:'VARCHAR',column22:'VARCHAR',column23:'VARCHAR',column24:'VARCHAR',
            column25:'VARCHAR',column26:'VARCHAR',column27:'VARCHAR',column28:'VARCHAR',column29:'VARCHAR'}})""")
        con.execute(f"""INSERT INTO estnorm
          SELECT municipio, cnpj_basico || ordem || dv, {norm_sql('fantasia')}, situacao, data_inicio
          FROM est WHERE fantasia IS NOT NULL AND fantasia <> ''""")
        # exato: fantasia OU razão social, mesma cidade (município = código IBGE dos dois lados)
        con.execute(f"""INSERT INTO matches
          SELECT DISTINCT l.lead_id, e.cnpj, e.situacao, emp2.natureza, e.data_inicio, 'exact'
          FROM (
            SELECT cnpj_basico || ordem || dv AS cnpj, {norm_sql('fantasia')} AS fantasia_norm,
                   situacao, data_inicio, municipio, cnpj_basico AS cb
            FROM est
          ) e
          JOIN emp2 ON emp2.cnpj_basico = e.cb
          JOIN leads l ON l.city = e.municipio
            AND (l.name_norm = e.fantasia_norm OR l.name_norm = emp2.razao_norm)""")
        csv_path.unlink()
        print(f"estabelecimentos: {z.name} cruzado", flush=True)

    def dedupe():
        # empate ambíguo (dois CNPJs diferentes pro mesmo lead) -> descarta; senão, 1 por lead
        con.execute("""DELETE FROM matches WHERE lead_id IN (
          SELECT lead_id FROM matches GROUP BY lead_id HAVING count(DISTINCT cnpj) > 1)""")
        con.execute("""DELETE FROM matches WHERE (lead_id, cnpj) IN (
          SELECT lead_id, cnpj FROM matches QUALIFY row_number() OVER (PARTITION BY lead_id ORDER BY cnpj) > 1)""")

    dedupe()

    # fuzzy conservador: primeiro token igual + distância de edição <= 1 (só leads sem match exato)
    con.execute("""INSERT INTO matches
      SELECT DISTINCT l.lead_id, e.cnpj, e.situacao, emp2.natureza, e.data_inicio, 'fuzzy'
      FROM leads l
      JOIN estnorm e ON e.municipio = l.city
      JOIN emp2 ON emp2.cnpj_basico = substr(e.cnpj, 1, 8)
      WHERE l.lead_id NOT IN (SELECT lead_id FROM matches)
        AND length(l.name_norm) >= 6
        AND split_part(l.name_norm, ' ', 1) = split_part(e.fantasia_norm, ' ', 1)
        AND levenshtein(l.name_norm, e.fantasia_norm) <= 1""")
    dedupe()

    stats = dict(con.execute("SELECT match, count(*) FROM matches GROUP BY 1").fetchall())
    print(f"cruzamento: {stats} de {total_leads} leads", flush=True)

    per_city = {}
    for city, lead_id, cnpj, sit, nat, desde, match in con.execute(
        "SELECT l.city, m.lead_id, m.cnpj, m.sit, m.nat, m.desde, m.match FROM matches m JOIN leads l ON l.lead_id = m.lead_id"
    ).fetchall():
        per_city.setdefault(city, {})[lead_id] = {
            "cnpj": cnpj, "sit": SITUACAO.get(sit, "?"), "nat": nat,
            "desde": (desde or "")[:4] or None, "match": match,
        }
    for city, leads in per_city.items():
        with gzip.open(OUT / f"{city}.json.gz", "wt", encoding="utf8") as f:
            json.dump(leads, f, ensure_ascii=False, separators=(",", ":"))
    manifest = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "leads": total_leads,
        "matched": sum(stats.values()),
        **stats,
        "cities": len(per_city),
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False))
    print("manifest:", json.dumps(manifest), flush=True)


if __name__ == "__main__":
    main()
