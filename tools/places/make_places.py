# Builds supabase/places.csv (Polish towns with coordinates) from GeoNames data (cities.json by lutangar, CC-BY GeoNames).
# Run:  python3 tools/places/make_places.py /path/to/cities.json
import json, sys, csv, os
REG = {"72": "dolnośląskie", "73": "kujawsko-pomorskie", "74": "łódzkie", "75": "lubelskie", "76": "lubuskie", "77": "małopolskie",
       "78": "mazowieckie", "79": "opolskie", "80": "podkarpackie", "81": "podlaskie", "82": "pomorskie", "83": "śląskie",
       "84": "świętokrzyskie", "85": "warmińsko-mazurskie", "86": "wielkopolskie", "87": "zachodniopomorskie"}
ALIAS = {"Warsaw": "Warszawa"}
import re
# same as SQL car_norm(): lower case, Polish/German letters to plain, anything else between words -> one space
def norm(s): return re.sub(r"[^a-z0-9]+", " ", s.lower().translate(str.maketrans("ąćęłńóśźżäöüéèëšžčřýáíúů", "acelnoszzaoueeeszcryaiuu"))).strip()
rows = {}
for c in json.load(open(sys.argv[1])):
    if c.get("country") != "PL" or c.get("admin1") not in REG: continue
    name = ALIAS.get(c["name"], c["name"])
    k = (norm(name), REG[c["admin1"]])
    if k not in rows: rows[k] = (norm(name), name, REG[c["admin1"]], round(float(c["lat"]), 4), round(float(c["lng"]), 4))
out = os.path.join(os.path.dirname(__file__), "..", "..", "supabase", "places.csv")
with open(out, "w", newline="") as f:
    w = csv.writer(f); w.writerow(["norm", "name", "region", "lat", "lon"])
    for r in sorted(rows.values()): w.writerow(r)
print(len(rows), "places ->", out)
