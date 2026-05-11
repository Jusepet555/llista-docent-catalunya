/* 
Llista Docent Catalunya · v5.11
core.js
Nucli funcional reconstruït a partir de la v4.14 estable.
Manté només la funcionalitat bona: dades precarregades, coordenades, filtres, ORS, municipis amb subfiles, comarques i exportació.
*/
const OFFICIAL_URL = "https://educacio.gencat.cat/web/.content/home/arees-actuacio/centres-serveis-educatius/centres/directori-centres/totcat-centres-educatius.csv";

let rawRows = [];
let schools = [];
let townsIndex = {};
let lastMainRows = [];
let lastComarcaRows = [];
let lastMode = "schools";
let detectedHeaders = [];
let lastDelimiter = ";";
let tolerantUsed = false;
let zerGroups = {};
let zerByCentreCode = {};
let maxComplexityCodes = new Set();
let maxComplexityNames = {};
let maxComplexitySources = {};
let maxComplexityReview = {};
let lastRoutingInfo = "Càlcul aproximat";
let lastRealRouteCount = 0;
const ORS_BASE_MATRIX_URL = "https://api.openrouteservice.org/v2/matrix";
const ORS_DEFAULT_MAX_CANDIDATES = 120;

let originMap = null;
let originMarker = null;
let manualOriginPoint = null;

function normalizeText(text) {
  return (text || "")
    .toString()
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "")
    .replace(/\s+/g, " ");
}

function detectDelimiter(text) {
  const firstLines = text.split(/\r?\n/).slice(0, 5).join("\n");
  const semis = (firstLines.match(/;/g) || []).length;
  const tabs = (firstLines.match(/\t/g) || []).length;
  const commas = (firstLines.match(/,/g) || []).length;
  if (tabs > semis && tabs > commas) return "\t";
  if (semis >= commas) return ";";
  return ",";
}

function parseCSV(text) {
  // El CSV oficial sol venir amb BOM i punt i coma. Eliminem BOM.
  text = text.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(text);
  lastDelimiter = delimiter === "\t" ? "tabulador" : delimiter;
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i+1];

    if (c === '"') {
      if (inQuotes && next === '"') { field += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (c === delimiter && !inQuotes) {
      row.push(field); field = "";
    } else if ((c === "\n" || c === "\r") && !inQuotes) {
      if (c === "\r" && next === "\n") i++;
      row.push(field); field = "";
      if (row.some(v => String(v).trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field || row.length) {
    row.push(field);
    if (row.some(v => String(v).trim() !== "")) rows.push(row);
  }
  return rows;
}

function decodeArrayBufferSmart(buffer) {
  let text = new TextDecoder("utf-8").decode(buffer);
  const badChars = (text.match(/�/g) || []).length;
  if (badChars > 5) {
    text = new TextDecoder("iso-8859-1").decode(buffer);
  }
  return text;
}


function looksLikeHeader(row) {
  const joined = normalizeText(row.join(" "));
  return joined.includes("codi") && (joined.includes("denomin") || joined.includes("centre") || joined.includes("municipi"));
}

function rowObjectsFromCSV(text) {
  const rows = parseCSV(text);
  if (!rows.length) return [];

  let headers, dataRows;
  if (looksLikeHeader(rows[0])) {
    headers = rows[0].map((h, idx) => h.trim() || "camp_" + idx);
    dataRows = rows.slice(1);
  } else {
    // Si no trobem capçalera, fem noms genèrics i treballarem per escaneig de files.
    const maxLen = Math.max(...rows.map(r => r.length));
    headers = Array.from({length: maxLen}, (_, i) => "camp_" + i);
    dataRows = rows;
  }

  detectedHeaders = headers;

  return dataRows.map((r, rowIndex) => {
    const obj = {};
    headers.forEach((h, i) => obj[h] = (r[i] || "").trim());
    obj.__raw = r;
    obj.__rowIndex = rowIndex + 1;
    obj.__rawJoined = r.join(" ");
    return obj;
  });
}

function getAny(obj, candidates) {
  const keys = Object.keys(obj).filter(k => !k.startsWith("__"));

  function normKey(k) {
    return normalizeText(k)
      .replace(/_/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  for (const cand of candidates) {
    const n = normalizeText(cand).replace(/_/g, " ").trim();

    // 1) coincidència exacta
    let key = keys.find(k => normKey(k) === n);
    if (key && obj[key] !== undefined && obj[key] !== "") return obj[key];

    // 2) coincidència exacta eliminant "nom " inicial
    key = keys.find(k => normKey(k).replace(/^nom /, "") === n);
    if (key && obj[key] !== undefined && obj[key] !== "") return obj[key];

    // 3) per camps problemàtics, evitem que "centre" agafi "codi centre"
    key = keys.find(k => {
      const nk = normKey(k);
      if (n === "centre" || n === "nom centre") {
        return (nk.includes("denominacio") || nk.includes("denominacio completa") || nk === "nom centre" || nk === "centre") && !nk.includes("codi");
      }
      if (n === "municipi" || n === "nom municipi") {
        return (nk === "municipi" || nk === "nom municipi") && !nk.includes("codi");
      }
      if (n === "comarca" || n === "nom comarca") {
        return (nk === "comarca" || nk === "nom comarca") && !nk.includes("codi");
      }
      return nk.includes(n) && !nk.startsWith("codi ");
    });
    if (key && obj[key] !== undefined && obj[key] !== "") return obj[key];
  }
  return "";
}

function getByHeaderContains(obj, needles) {
  const keys = Object.keys(obj);
  for (const k of keys) {
    const nk = normalizeText(k);
    if (needles.some(n => nk.includes(normalizeText(n))) && obj[k]) return obj[k];
  }
  return "";
}

function toNumber(value) {
  if (value === undefined || value === null) return NaN;
  let s = String(value).trim().replace(/\s/g, "");
  if (!s) return NaN;
  s = s.replace(",", ".");
  return Number(s);
}

function utm31ToLatLon(x, y) {
  x = toNumber(x); y = toNumber(y);
  if (!isFinite(x) || !isFinite(y) || x < 100000 || y < 4000000) return null;

  const a = 6378137.0;
  const eccSquared = 0.00669438002290;
  const k0 = 0.9996;
  const longOrigin = 3 * Math.PI / 180;
  const e1 = (1 - Math.sqrt(1 - eccSquared)) / (1 + Math.sqrt(1 - eccSquared));
  const xAdj = x - 500000.0;
  const M = y / k0;
  const mu = M / (a * (1 - eccSquared/4 - 3*eccSquared*eccSquared/64 - 5*Math.pow(eccSquared,3)/256));

  const phi1Rad = mu + (3*e1/2 - 27*Math.pow(e1,3)/32) * Math.sin(2*mu)
    + (21*e1*e1/16 - 55*Math.pow(e1,4)/32) * Math.sin(4*mu)
    + (151*Math.pow(e1,3)/96) * Math.sin(6*mu);

  const eccPrimeSquared = eccSquared / (1 - eccSquared);
  const N1 = a / Math.sqrt(1 - eccSquared * Math.sin(phi1Rad) * Math.sin(phi1Rad));
  const T1 = Math.tan(phi1Rad) * Math.tan(phi1Rad);
  const C1 = eccPrimeSquared * Math.cos(phi1Rad) * Math.cos(phi1Rad);
  const R1 = a * (1 - eccSquared) / Math.pow(1 - eccSquared * Math.sin(phi1Rad) * Math.sin(phi1Rad), 1.5);
  const D = xAdj / (N1 * k0);

  const lat = phi1Rad - (N1 * Math.tan(phi1Rad) / R1) *
    (D*D/2 - (5 + 3*T1 + 10*C1 - 4*C1*C1 - 9*eccPrimeSquared) * Math.pow(D,4)/24
    + (61 + 90*T1 + 298*C1 + 45*T1*T1 - 252*eccPrimeSquared - 3*C1*C1) * Math.pow(D,6)/720);

  const lon = longOrigin + (D - (1 + 2*T1 + C1) * Math.pow(D,3)/6
    + (5 - 2*C1 + 28*T1 - 3*C1*C1 + 8*eccPrimeSquared + 24*T1*T1) * Math.pow(D,5)/120) / Math.cos(phi1Rad);

  return { lat: lat * 180 / Math.PI, lon: lon * 180 / Math.PI };
}


function normalizeZerName(name) {
  return normalizeText(name)
    .replace(/^zer\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitMunicipisList(text) {
  return String(text || "")
    .split(/[,|]/)
    .map(x => x.trim())
    .filter(Boolean);
}

function loadZerTableFromText(text) {
  const rows = parseCSV(text);
  if (!rows.length) return 0;

  let start = 0;
  let headers = rows[0].map(h => normalizeText(h));
  const hasHeader = headers.some(h => h.includes("zer")) || headers.some(h => h.includes("municip"));
  if (!hasHeader) headers = [];
  else start = 1;

  let count = 0;
  const grouped = {};

  function headerIndex(preferred, fallback = []) {
    if (!headers.length) return -1;

    // Primer, coincidències exactes.
    for (const p of preferred) {
      const n = normalizeText(p);
      const idx = headers.findIndex(h => h === n);
      if (idx >= 0) return idx;
    }

    // Després, continguts preferits.
    for (const p of preferred) {
      const n = normalizeText(p);
      const idx = headers.findIndex(h => h.includes(n));
      if (idx >= 0) return idx;
    }

    for (const f of fallback) {
      const n = normalizeText(f);
      const idx = headers.findIndex(h => h.includes(n));
      if (idx >= 0) return idx;
    }

    return -1;
  }

  const idxCodi = headerIndex(["codi_centre", "codi centre", "codi"]);
  const idxZer = headerIndex(["nom_zer", "nom zer", "zer"]);
  // IMPORTANT v3.7: si el fitxer és detallat, preferim municipis_zer, no municipi_escola.
  const idxMunicipisZer = headerIndex(
    ["municipis_zer", "municipis zer", "municipis"],
    ["municipis de la zer", "municipis agrupats"]
  );
  const idxMunicipiEscola = headerIndex(["municipi_escola", "municipi escola"], ["municipi"]);

  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    let codi = "";
    let nomZer = "";
    let municipisText = "";

    if (headers.length) {
      codi = idxCodi >= 0 ? (r[idxCodi] || "").trim() : "";
      nomZer = idxZer >= 0 ? (r[idxZer] || "").trim() : "";
      municipisText = idxMunicipisZer >= 0 ? (r[idxMunicipisZer] || "").trim() : "";

      // Si no hi ha municipis_zer, usem municipi_escola per anar agrupant.
      if (!municipisText && idxMunicipiEscola >= 0) {
        municipisText = (r[idxMunicipiEscola] || "").trim();
      }
    } else {
      if (r.length >= 3) {
        codi = (r[0] || "").trim();
        nomZer = (r[1] || "").trim();
        municipisText = (r[2] || "").trim();
      } else {
        nomZer = (r[0] || "").trim();
        municipisText = (r[1] || "").trim();
      }
    }

    const municipis = splitMunicipisList(municipisText);
    if (nomZer && municipis.length) {
      const key = normalizeZerName(nomZer);
      if (!grouped[key]) grouped[key] = { nom_zer: nomZer, municipis: new Set(), codis: [] };
      municipis.forEach(m => grouped[key].municipis.add(m));
      if (codi) grouped[key].codis.push(codi);
    }
  }

  Object.values(grouped).forEach(g => {
    const municipis = Array.from(g.municipis).sort((a,b) => a.localeCompare(b));
    zerGroups[normalizeZerName(g.nom_zer)] = { nom_zer: g.nom_zer, municipis };
    g.codis.forEach(codi => {
      zerByCentreCode[codi] = { nom_zer: g.nom_zer, municipis };
    });
    count++;
  });

  // Actualitzem centres ja carregats.
  schools = schools.map(s => enrichZerData(s));
  buildTownsIndex();
  updateDebug();
  createList();

  return count;
}

function loadManualZerFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const text = decodeArrayBufferSmart(reader.result);
    const count = loadZerTableFromText(text);
    alert(`Taula de ZER carregada: ${count} agrupacions detectades.`);
  };
  reader.onerror = () => alert("No s'ha pogut llegir el fitxer de ZER.");
  reader.readAsArrayBuffer(file);
}

function guessZerNameFromText(text) {
  const raw = String(text || "");
  const match = raw.match(/ZER\s+([^;,\n\r]+)/i);
  if (match) return ("ZER " + match[1]).trim();
  return "";
}

function enrichZerData(s) {
  const byCode = s.id && zerByCentreCode[s.id] ? zerByCentreCode[s.id] : null;
  if (byCode) {
    return {
      ...s,
      rural: true,
      zer: true,
      nom_zer: byCode.nom_zer,
      zer_municipis: byCode.municipis
    };
  }

  let nomZer = s.nom_zer && s.nom_zer !== "ZER detectada al directori" ? s.nom_zer : "";
  if (!nomZer) nomZer = guessZerNameFromText((s.nom || "") + " " + (s.estudis || "") + " " + (s.adreca || ""));

  const group = nomZer ? zerGroups[normalizeZerName(nomZer)] : null;

  if (group) {
    return {
      ...s,
      rural: true,
      zer: true,
      nom_zer: group.nom_zer,
      zer_municipis: group.municipis
    };
  }

  return {
    ...s,
    zer_municipis: s.zer ? [] : (s.zer_municipis || [])
  };
}


function cleanCentreCode(code) {
  const m = String(code || "").match(/\d{8}/);
  return m ? m[0] : "";
}

function loadMaxComplexityTableFromText(text) {
  const rows = parseCSV(text);
  if (!rows.length) return 0;

  let start = 0;
  let headers = rows[0].map(h => normalizeText(h));
  const hasHeader = headers.some(h => h.includes("codi")) || headers.some(h => h.includes("centre"));
  if (hasHeader) start = 1;
  else headers = [];

  function idxFor(names) {
    if (!headers.length) return -1;
    for (const name of names) {
      const n = normalizeText(name);
      let idx = headers.findIndex(h => h === n);
      if (idx >= 0) return idx;
      idx = headers.findIndex(h => h.includes(n));
      if (idx >= 0) return idx;
    }
    return -1;
  }

  const idxCodi = idxFor(["codi_centre", "codi centre", "codi"]);
  const idxNom = idxFor(["nom_centre", "nom centre", "centre"]);
  const idxFont = idxFor(["font_normativa", "font", "origen_extraccio"]);
  const idxRevisio = idxFor(["estat_revisio", "revisio", "revisió"]);

  let count = 0;
  for (let i=start; i<rows.length; i++) {
    const r = rows[i];
    let code = idxCodi >= 0 ? cleanCentreCode(r[idxCodi]) : cleanCentreCode(r[0]);
    let name = idxNom >= 0 ? (r[idxNom] || "").trim() : (r[1] || "").trim();
    let source = idxFont >= 0 ? (r[idxFont] || "").trim() : "DOGC núm. 9282 / Resolució EDF/3852/2024, annex 3";
    let review = idxRevisio >= 0 ? (r[idxRevisio] || "").trim() : "Revisable";
    if (!code) {
      const joined = r.join(" ");
      code = cleanCentreCode(joined);
    }
    if (code) {
      maxComplexityCodes.add(code);
      if (name) maxComplexityNames[code] = name;
      if (source) maxComplexitySources[code] = source;
      if (review) maxComplexityReview[code] = review;
      count++;
    }
  }
  schools = schools.map(s => enrichMaxComplexityData(s));
  updateDebug();
  createList();
  return count;
}

function loadManualMaxFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const text = decodeArrayBufferSmart(reader.result);
    const count = loadMaxComplexityTableFromText(text);
    alert(`Taula de màxima complexitat carregada: ${count} codis detectats.`);
  };
  reader.onerror = () => alert("No s'ha pogut llegir el fitxer de màxima complexitat.");
  reader.readAsArrayBuffer(file);
}

function enrichMaxComplexityData(s) {
  const code = cleanCentreCode(s.id);
  if (code && maxComplexityCodes.has(code)) {
    return { ...s, maxima_complexitat: true, max_complexity_source: maxComplexitySources[code] || "DOGC núm. 9282 / Resolució EDF/3852/2024, annex 3", max_complexity_review: maxComplexityReview[code] || "Revisable" };
  }
  return { ...s, maxima_complexitat: false, max_complexity_source: "" };
}

function findCell(raw, tests) {
  for (const cell of raw || []) {
    const n = normalizeText(cell);
    if (tests.some(t => t(n, cell))) return cell.trim();
  }
  return "";
}

function findSchoolName(row) {
  // En el CSV oficial, columna 1 = Denominació completa.
  if (row["Denominació completa"]) return row["Denominació completa"];
  if (row["Denominacio completa"]) return row["Denominacio completa"];
  if (row["denominacio_completa"]) return row["denominacio_completa"];
  if (row.__raw && row.__raw[1] && !/^\d{8}$/.test(row.__raw[1].trim())) return row.__raw[1].trim();

  const named = getAny(row, [
    "denominacio_completa","denominació completa","denominacio completa","denominació",
    "denominacio","nom_centre","nom centre"
  ]);
  if (named && !/^\d{8}$/.test(named.trim())) return named;

  const raw = row.__raw || [];
  return findCell(raw, [
    n => n.startsWith("escola "),
    n => n.includes(" escola "),
    n => n.includes("institut escola"),
    n => n.includes("zer ")
  ]);
}

function findMunicipi(row) {
  // En el CSV oficial, el municipi textual acostuma a estar després del codi de municipi.
  if (row["Municipi"] && !/^\d+$/.test(row["Municipi"].trim())) return row["Municipi"];
  if (row["municipi"] && !/^\d+$/.test(row["municipi"].trim())) return row["municipi"];

  // Si hi ha capçalera real, busquem "Nom municipi" o camp sense "codi".
  const byHeader = getAny(row, ["nom municipi","municipi"]);
  if (byHeader && !/^\d+$/.test(byHeader.trim())) return byHeader;

  // Fallback posicional provat amb el CSV oficial: camp 15 sol ser el nom del municipi.
  if (row.__raw) {
    const candidates = [15, 16, 14, 13, 17, 18, 19, 20];
    for (const idx of candidates) {
      const v = (row.__raw[idx] || "").trim();
      if (v && !/^\d+$/.test(v) && !/^\d{5}$/.test(v) && !/^[-+]?\d+[,.]?\d*$/.test(v)) return v;
    }
  }

  return "";
}

function findComarca(row) {
  if (row["Comarca"] && !/^\d+$/.test(row["Comarca"].trim())) return row["Comarca"];
  if (row["comarca"] && !/^\d+$/.test(row["comarca"].trim())) return row["comarca"];

  const byHeader = getAny(row, ["nom comarca","comarca"]);
  if (byHeader && !/^\d+$/.test(byHeader.trim())) return byHeader;

  const comarques = COMARQUES.map(c => normalizeText(c.comarca));
  if (row.__raw) {
    for (const cell of row.__raw) {
      if (comarques.includes(normalizeText(cell))) return cell.trim();
    }
    // Fallback posicional habitual: camp 13 pot ser nom de comarca.
    const candidates = [13, 12, 14];
    for (const idx of candidates) {
      const v = (row.__raw[idx] || "").trim();
      if (v && !/^\d+$/.test(v) && comarques.includes(normalizeText(v))) return v;
    }
  }
  return "";
}

function extractStudies(row) {
  let s = getAny(row, [
    "estudis","ensenyaments","codis_estudis","codi_estudis",
    "nivells educatius","nivells","oferta educativa"
  ]);
  const all = row.__rawJoined || "";
  // Encara que no sapiguem columna, si EPRI/EINF apareix en qualsevol camp, ho guardem.
  const found = [];
  if (/EINF\w*/i.test(all)) found.push(...(all.match(/EINF\w*/gi) || []));
  if (/EPRI\w*/i.test(all)) found.push(...(all.match(/EPRI\w*/gi) || []));
  if (found.length) s += " " + [...new Set(found)].join(" ");
  return s.trim();
}

function detectLatLon(row) {
  const geoX = getAny(row, [
    "geo_x","geo x","coordenades geo x","coordenada geo x","longitud","lon","lng",
    "coordenades geographiques x","coordenades geogràfiques x"
  ]) || getByHeaderContains(row, ["geo x", "geografiques x", "geogràfiques x"]);
  const geoY = getAny(row, [
    "geo_y","geo y","coordenades geo y","coordenada geo y","latitud","lat",
    "coordenades geographiques y","coordenades geogràfiques y"
  ]) || getByHeaderContains(row, ["geo y", "geografiques y", "geogràfiques y"]);

  const lon = toNumber(geoX);
  const lat = toNumber(geoY);
  if (isFinite(lat) && isFinite(lon) && lat > 40 && lat < 43.5 && lon > -1 && lon < 4) {
    return { lat, lon };
  }

  const utmX = getAny(row, [
    "utm_x","utm x","coordenades utm x","coordenada utm x","coordenada_x","x"
  ]) || getByHeaderContains(row, ["utm x"]);
  const utmY = getAny(row, [
    "utm_y","utm y","coordenades utm y","coordenada utm y","coordenada_y","y"
  ]) || getByHeaderContains(row, ["utm y"]);
  const utm = utm31ToLatLon(utmX, utmY);
  if (utm) return utm;

  // Últim recurs: escanejar parelles de números de la fila.
  const nums = (row.__raw || []).map(toNumber);
  for (let i=0; i<nums.length-1; i++) {
    const a = nums[i], b = nums[i+1];
    // lon, lat
    if (isFinite(a) && isFinite(b) && b > 40 && b < 43.5 && a > -1 && a < 4) return {lat:b, lon:a};
    // lat, lon
    if (isFinite(a) && isFinite(b) && a > 40 && a < 43.5 && b > -1 && b < 4) return {lat:a, lon:b};
    const u = utm31ToLatLon(a,b);
    if (u) return u;
  }
  return null;
}

function isPublicRow(row) {
  const code = getAny(row, ["codi_naturalesa","codi naturalesa"]);
  const nature = getAny(row, ["nom_naturalesa","naturalesa","titularitat","nom_titularitat"]);
  const all = normalizeText((row.__rawJoined || "") + " " + nature);
  return code === "1" || all.includes("public") || all.includes("publica") || all.includes("pública") || all.includes("departament d educacio");
}

function detectSchool(row, tolerant=false) {
  const code = getAny(row, ["codi_centre","codi centre","codi"]);
  const name = findSchoolName(row);
  const address = getAny(row, ["adreca","adreça","direccio","direcció"]);
  const st = getAny(row, ["servei_territorial","servei territorial","delegacio","delegació"]);
  const comarca = findComarca(row);
  const municipi = findMunicipi(row);
  const localitat = getAny(row, ["localitat","nom_localitat","nom localitat"]);
  const latlon = detectLatLon(row);
  const studies = extractStudies(row);

  const nName = normalizeText(name);
  const nAll = normalizeText((row.__rawJoined || "") + " " + name + " " + studies);
  const looksLikeOnlyCode = /^\d{8}$/.test(String(name || "").trim());
  const includeInstitutEscola = document.getElementById("includeInstitutEscola")?.checked ?? true;
  const strict = document.getElementById("strictInfantilPrimary")?.checked ?? false;

  const isPublic = isPublicRow(row);
  const hasPrimary = /\bEPRI\b/i.test(studies) || nAll.includes(" epri ");
  const hasInfant = /\bEINF/i.test(studies) || nAll.includes(" einf");

  const isSchoolByName =
    nName.startsWith("escola ") ||
    nName.startsWith("esc ") ||
    nName.includes(" escola ") ||
    (includeInstitutEscola && (nName.includes("institut escola") || nName.startsWith("ie ")));

  const exclude =
    nName.includes("bressol") ||
    nName.includes("llar d infants") ||
    nName.includes("llar dinfants") ||
    nName.includes("adults") ||
    nName.includes("oficial d idiomes") ||
    nName.includes("conservatori") ||
    nName.includes("educacio especial") ||
    nName.includes("cee ") ||
    nName.includes("centre de formacio") ||
    nName.includes("camp d aprenentatge") ||
    nName.includes(" eap ") ||
    nName.includes(" crp ");

  const infantilPrimariaConfirmed = hasPrimary && hasInfant;
  const allowedByStudies = strict ? infantilPrimariaConfirmed : true;

  const zer = nName.includes("zer") || nAll.includes(" zer ");
  const rural = zer;
  const maxima = false;

  // Mode normal: demana públic + nom d'escola + coordenades + municipi.
  // Mode tolerant: si no troba dades perfectes però la fila sembla escola, l'accepta.
  const accept =
    !exclude &&
    name &&
    !looksLikeOnlyCode &&
    isSchoolByName &&
    allowedByStudies &&
    (tolerant ? true : isPublic) &&
    (tolerant ? true : latlon) &&
    (tolerant ? true : municipi);

  if (!accept) return null;

  const coord = latlon || approximateByMunicipi(municipi || localitat || comarca);

  if (!coord) return null;

  return enrichZerData({
    id: code || ("fila-" + row.__rowIndex),
    nom: name,
    municipi: municipi || localitat || "Municipi pendent",
    localitat,
    comarca: comarca || "Comarca pendent",
    servei_territorial: st,
    adreca: address,
    estudis: studies || (infantilPrimariaConfirmed ? "EINF/EPRI detectat" : "Estudis no confirmats"),
    infantilPrimariaConfirmed,
    publicConfirmed: isPublic,
    lat: coord.lat,
    lon: coord.lon,
    rural,
    zer,
    nom_zer: zer ? "ZER detectada al directori" : "",
    maxima_complexitat: maxima,
    font: tolerant ? "Directori oficial · mode tolerant" : "Directori oficial"
  });
}

function approximateByMunicipi(name) {
  if (!name) return null;
  const n = normalizeText(name);
  const comarca = COMARQUES.find(c => normalizeText(c.capital) === n || normalizeText(c.comarca) === n);
  if (comarca) return {lat: comarca.lat, lon: comarca.lon};
  if (townsIndex[n]) return {lat: townsIndex[n].lat, lon: townsIndex[n].lon};
  return null;
}

function dedupeSchools(list) {
  const seen = new Set();
  const out = [];
  for (const s of list) {
    const key = normalizeText((s.id || "") + "|" + s.nom + "|" + s.municipi);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}

function buildSchools(objects) {
  rawRows = objects;
  tolerantUsed = false;
  let normal = objects.map(r => detectSchool(r, false)).filter(Boolean);

  // Si el mode normal queda buit o massa baix, fem mode tolerant.
  if (normal.length < 10) {
    const tolerant = objects.map(r => detectSchool(r, true)).filter(Boolean);
    if (tolerant.length > normal.length) {
      normal = tolerant;
      tolerantUsed = true;
    }
  }

  schools = dedupeSchools(normal).map(s => enrichMaxComplexityData(s));
  buildTownsIndex();
  updateDebug();
}

function buildTownsIndex() {
  townsIndex = {};

  // Primer capitals de comarca, perquè serveixin de fallback de coordenades.
  COMARQUES.forEach(c => {
    const key = normalizeText(c.capital);
    if (!townsIndex[key]) townsIndex[key] = { name: c.capital, lat: c.lat, lon: c.lon, count: 1 };
  });

  schools.forEach(s => {
    const key = normalizeText(s.municipi);
    if (!townsIndex[key]) townsIndex[key] = { name: s.municipi, lat: 0, lon: 0, count: 0 };
    // Si venia de capital, reiniciem acumulador real.
    if (townsIndex[key].count === 1 && COMARQUES.some(c => normalizeText(c.capital) === key)) {
      townsIndex[key] = { name: s.municipi, lat: 0, lon: 0, count: 0 };
    }
    townsIndex[key].lat += s.lat;
    townsIndex[key].lon += s.lon;
    townsIndex[key].count += 1;
  });
  Object.values(townsIndex).forEach(t => {
    if (t.count > 0) {
      t.lat /= t.count;
      t.lon /= t.count;
    }
  });
}

function setStatus(text, type="loading") {
  const box = document.getElementById("dataStatus");
  box.className = "status " + type;
  box.textContent = text;
}

async function loadOfficial() {
  setStatus("Actualitzant el directori oficial del Departament...", "loading");
  try {
    const response = await fetch(OFFICIAL_URL, { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const buffer = await response.arrayBuffer();
    const text = decodeArrayBufferSmart(buffer);
    const objects = rowObjectsFromCSV(text);
    buildSchools(objects);
    if (typeof PRELOADED_ZER_CSV !== "undefined") loadZerTableFromText(PRELOADED_ZER_CSV);
    if (typeof PRELOADED_MAX_COMPLEXITY_CSV !== "undefined") loadMaxComplexityTableFromText(PRELOADED_MAX_COMPLEXITY_CSV);
    const mode = tolerantUsed ? " S'ha activat el mode tolerant." : "";
    setStatus(`Dades oficials actualitzades: ${rawRows.length} files llegides, ${schools.length} escoles detectades. Separador: ${lastDelimiter}.${mode}`, "ok");
    createList();
  } catch (err) {
    setStatus("No s'ha pogut actualitzar automàticament. Es mantenen les dades precarregades si ja estan disponibles. Error: " + err.message, "error");
    updateDebug();
  }
}

function loadManualFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const text = decodeArrayBufferSmart(reader.result);
    const objects = rowObjectsFromCSV(text);
    buildSchools(objects);
    const mode = tolerantUsed ? " S'ha activat el mode tolerant." : "";
    setStatus(`CSV carregat manualment: ${rawRows.length} files llegides, ${schools.length} escoles detectades. Separador: ${lastDelimiter}.${mode}`, "ok");
    createList();
  };
  reader.onerror = () => setStatus("No s'ha pogut llegir el fitxer CSV.", "error");
  reader.readAsArrayBuffer(file);
}

function findOrigin(input) {
  const wanted = normalizeText(input);
  if (townsIndex[wanted]) return { ...townsIndex[wanted], fallback: false };

  const key = Object.keys(townsIndex).find(k => k.includes(wanted) || wanted.includes(k));
  if (key && wanted.length > 2) return { ...townsIndex[key], fallback: false };

  const comarca = COMARQUES.find(c => normalizeText(c.comarca) === wanted || normalizeText(c.capital) === wanted);
  if (comarca) return { name: comarca.capital, lat: comarca.lat, lon: comarca.lon, fallback: false };

  const fallback = townsIndex[normalizeText("Roquetes")] || townsIndex[normalizeText("Tortosa")] || { name: "Tortosa", lat: 40.8125, lon: 0.5214, count: 1 };
  return { ...fallback, fallback: true };
}

function haversineKm(aLat, aLon, bLat, bLon) {
  const R = 6371;
  const dLat = (bLat - aLat) * Math.PI / 180;
  const dLon = (bLon - aLon) * Math.PI / 180;
  const lat1 = aLat * Math.PI / 180;
  const lat2 = bLat * Math.PI / 180;
  const x = Math.sin(dLat/2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon/2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1-x));
}

function estimateRoute(origin, target) {
  const straight = haversineKm(origin.lat, origin.lon, target.lat, target.lon);
  const roadKm = Math.max(0.8, straight * 1.28 + 1.5);
  let avgSpeed = 68;
  if (roadKm < 12) avgSpeed = 38;
  else if (roadKm < 35) avgSpeed = 55;
  const minutes = Math.round((roadKm / avgSpeed) * 60 + 4);
  return { distance: Math.round(roadKm * 10) / 10, time: minutes };
}


function formatCoord(n) {
  const x = Number(n);
  return Number.isFinite(x) ? x.toFixed(5) : "";
}

function routeCheckUrl(origin, dest) {
  if (!origin || !dest) return "";
  if (!Number.isFinite(Number(origin.lat)) || !Number.isFinite(Number(origin.lon)) ||
      !Number.isFinite(Number(dest.lat)) || !Number.isFinite(Number(dest.lon))) {
    return "";
  }
  return `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${origin.lat}%2C${origin.lon}%3B${dest.lat}%2C${dest.lon}`;
}

function makeRouteMeta(origin, s) {
  return {
    route_check_url: routeCheckUrl(origin, s),
    origin_lat: Number(origin.lat),
    origin_lon: Number(origin.lon),
    dest_lat: Number(s.lat),
    dest_lon: Number(s.lon),
    origin_label: origin.label || origin.name || "Origen"
  };
}

function renderRouteCheck(s) {
  if (!s.route_check_url) return "";
  const coords = `Origen ${formatCoord(s.origin_lat)}, ${formatCoord(s.origin_lon)} · Destí ${formatCoord(s.dest_lat)}, ${formatCoord(s.dest_lon)}`;
  return `<a class="route-check" href="${s.route_check_url}" target="_blank" rel="noopener">Comprovar ruta</a><span class="route-coords">${coords}</span>`;
}



function parseCombinedCoords(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;

  // Accepta formats habituals:
  // 40.81612, 0.40542
  // 40,81612, 0,40542  (intenta corregir decimals amb coma)
  // @40.81612,0.40542,17z
  const match = raw.match(/@?\s*(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)/);
  if (!match) return null;

  const lat = Number(match[1].replace(",", "."));
  const lon = Number(match[2].replace(",", "."));

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;

  return { lat, lon };
}

function applyCombinedCoords() {
  const input = document.getElementById("coordsCombined");
  const parsed = parseCombinedCoords(input?.value);
  if (!parsed) return false;
  return setMapPoint(parsed.lat, parsed.lon, "combined");
}


function parseCoordValue(value) {
  if (value === null || value === undefined) return NaN;
  return Number(String(value).trim().replace(",", "."));
}

function setMapPoint(lat, lon, source = "manual") {
  lat = Number(lat);
  lon = Number(lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;

  manualOriginPoint = { lat, lon, source };
  const latInput = document.getElementById("manualLat");
  const lonInput = document.getElementById("manualLon");
  if (latInput) latInput.value = lat.toFixed(6);
  if (lonInput) lonInput.value = lon.toFixed(6);
  const combinedInput = document.getElementById("coordsCombined");
  if (combinedInput) combinedInput.value = `${lat.toFixed(6)}, ${lon.toFixed(6)}`;

  const status = document.getElementById("mapPointStatus");
  if (status) {
    status.className = "route-status ok";
    status.innerHTML = `<span class="map-point-pill">Punt exacte indicat</span> ${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  }
  return true;
}

function clearMapPoint() {
  manualOriginPoint = null;
  const latInput = document.getElementById("manualLat");
  const lonInput = document.getElementById("manualLon");
  if (latInput) latInput.value = "";
  if (lonInput) lonInput.value = "";
  const combinedInput = document.getElementById("coordsCombined");
  if (combinedInput) combinedInput.value = "";
  if (originMarker && originMap) {
    originMap.removeLayer(originMarker);
    originMarker = null;
  }
  const status = document.getElementById("mapPointStatus");
  if (status) {
    status.className = "route-status muted";
    status.textContent = "Cap punt exacte indicat.";
  }
}

function getManualOriginFromInputs() {
  const combined = parseCombinedCoords(document.getElementById("coordsCombined")?.value);
  if (combined) {
    manualOriginPoint = { lat: combined.lat, lon: combined.lon, source: "combined" };
    return manualOriginPoint;
  }

  const lat = parseCoordValue(document.getElementById("manualLat")?.value);
  const lon = parseCoordValue(document.getElementById("manualLon")?.value);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    manualOriginPoint = { lat, lon, source: "inputs" };
    return manualOriginPoint;
  }
  return manualOriginPoint;
}

function applyManualOriginIfAny(origin) {
  const p = getManualOriginFromInputs();
  if (!p || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lon))) return origin;
  return {
    ...origin,
    lat: Number(p.lat),
    lon: Number(p.lon),
    label: "Coordenades exactes de casa",
    exact_origin: true,
    manual_map_origin: true,
    geocode_warning: ""
  };
}

function initOriginMap(force = false) {
  // v5.11: mapa intern desactivat per rendiment.
  return;
}



function openExternalMap(provider = "google") {
  const home = encodeURIComponent("Catalunya");
  const lat = parseCoordValue(document.getElementById("manualLat")?.value);
  const lon = parseCoordValue(document.getElementById("manualLon")?.value);

  let url = "";
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    url = provider === "osm"
      ? `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=18/${lat}/${lon}`
      : `https://www.google.com/maps?q=${lat},${lon}`;
  } else {
    url = provider === "osm"
      ? `https://www.openstreetmap.org/search?query=${home}`
      : `https://www.google.com/maps/search/${home}`;
  }
  window.open(url, "_blank", "noopener");
}

function useBrowserLocation() {
  const status = document.getElementById("mapPointStatus");
  if (!navigator.geolocation) {
    if (status) {
      status.className = "route-status warn";
      status.textContent = "Aquest navegador no permet obtenir la ubicació. Escriu les coordenades manualment.";
    }
    return;
  }

  if (status) {
    status.className = "route-status warn";
    status.textContent = "Demanant permís per obtenir la ubicació...";
  }

  navigator.geolocation.getCurrentPosition(
    pos => {
      const lat = pos.coords.latitude;
      const lon = pos.coords.longitude;
      initOriginMap(true);
      setMapPoint(lat, lon, "browser");
      if (status) {
        status.className = "route-status ok";
        status.textContent = `Ubicació detectada: ${lat.toFixed(5)}, ${lon.toFixed(5)}. Revisa que sigui correcta.`;
      }
    },
    err => {
      if (status) {
        status.className = "route-status warn";
        status.textContent = "No s'ha pogut obtenir la ubicació. Pots marcar el punt al mapa o escriure coordenades.";
      }
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
  );
}


function centerMapOnTown() {
  // v5.11: sense mapa intern.
  return;
}


async function geocodeOriginAddress(origin) {
  const useReal = document.getElementById("useRealRoutes")?.checked;
  const apiKey = (document.getElementById("orsApiKey")?.value || "").trim();
  const addressRaw = (document.getElementById("originAddress")?.value || "").trim();
  const homeText = (document.getElementById("homeInput")?.value || "").trim();
  const statusEl = document.getElementById("routeStatus");

  if (!useReal || !apiKey || !addressRaw) {
    return { ...origin, label: origin.name || "Origen aproximat", exact_origin: false, geocode_warning: "" };
  }

  function routeStatus(text, cls="muted") {
    if (!statusEl) return;
    statusEl.className = "route-status " + cls;
    statusEl.textContent = text;
  }

  function originDistanceKm(lat, lon) {
    return haversineKm(Number(origin.lat), Number(origin.lon), Number(lat), Number(lon));
  }

  try {
    routeStatus("Geocodificant l'adreça d'origen amb filtre de proximitat...", "warn");

    // v5.11: no busquem mai només el carrer. Afegim el municipi indicat i Catalunya/Espanya.
    let query = addressRaw;
    const normAddress = normalizeText(addressRaw);
    const normHome = normalizeText(homeText);
    if (homeText && !normAddress.includes(normHome)) {
      query = `${addressRaw}, ${homeText}`;
    }
    query = `${query}, Catalunya, Espanya`;

    const params = new URLSearchParams({
      size: "5",
      "boundary.country": "ES",
      "focus.point.lat": String(origin.lat),
      "focus.point.lon": String(origin.lon),
      text: query
    });

    const url = "https://api.openrouteservice.org/geocode/search?" + params.toString();
    const response = await fetch(url, {
      headers: {
        "Authorization": apiKey,
        "Accept": "application/json"
      }
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errText.slice(0, 180)}`);
    }

    const data = await response.json();
    const features = data.features || [];
    if (!features.length) {
      throw new Error("No s'ha trobat cap coordenada per aquesta adreça.");
    }

    const candidates = features
      .map(f => {
        const coords = f.geometry && f.geometry.coordinates ? f.geometry.coordinates : null;
        if (!coords) return null;
        const [lon, lat] = coords;
        return {
          feature: f,
          lat: Number(lat),
          lon: Number(lon),
          label: f.properties?.label || query,
          distance: originDistanceKm(Number(lat), Number(lon))
        };
      })
      .filter(x => x && Number.isFinite(x.lat) && Number.isFinite(x.lon))
      .sort((a,b) => a.distance - b.distance);

    if (!candidates.length) {
      throw new Error("No s'ha trobat cap coordenada vàlida.");
    }

    const best = candidates[0];

    // Protecció important: si el geocodificador envia massa lluny, no l'acceptem automàticament.
    // Amb 25 km deixem marge per pobles petits, disseminats i nuclis agregats, però evitem errors grossos.
    if (best.distance > 25) {
      const msg = `L'adreça trobada és massa lluny del municipi indicat (${Math.round(best.distance)} km). Es manté el punt aproximat del municipi. Escriu l'adreça amb municipi i província, per exemple: "${addressRaw}, ${homeText}, Tarragona".`;
      routeStatus(msg, "warn");
      return {
        ...origin,
        label: origin.name || "Origen aproximat",
        exact_origin: false,
        geocode_warning: msg
      };
    }

    const warning = best.distance > 8
      ? `Avís: l'adreça s'ha localitzat a ${Math.round(best.distance)} km del punt de referència del municipi. Revisa "Comprovar ruta".`
      : "";

    return {
      ...origin,
      lat: best.lat,
      lon: best.lon,
      label: best.label,
      exact_origin: true,
      geocode_warning: warning
    };
  } catch (err) {
    const msg = "No s'ha pogut localitzar l'adreça exacta. Es farà servir el punt aproximat del municipi. Error: " + err.message;
    routeStatus(msg, "warn");
    return { ...origin, label: origin.name || "Origen aproximat", exact_origin: false, geocode_warning: msg };
  }
}


async function applyRealRoutesIfRequested(origin, enriched) {
  lastRoutingInfo = "Càlcul aproximat";
  lastRealRouteCount = 0;

  const statusEl = document.getElementById("routeStatus");
  function routeStatus(text, cls="muted") {
    if (!statusEl) return;
    statusEl.className = "route-status " + cls;
    statusEl.textContent = text;
  }

  const useReal = document.getElementById("useRealRoutes")?.checked;
  const apiKey = (document.getElementById("orsApiKey")?.value || "").trim();
  const profile = document.getElementById("routeProfile")?.value || "driving-car";
  const candidateLimit = Math.min(
    parseInt(document.getElementById("orsCandidateLimit")?.value || ORS_DEFAULT_MAX_CANDIDATES, 10),
    200
  );

  if (!useReal) {
    routeStatus("Rutes reals no activades. S'està fent servir càlcul aproximat.", "warn");
    return enriched.map(s => ({ ...s, real_route: false, route_source: "aproximat" }));
  }

  if (!apiKey) {
    routeStatus("Has marcat rutes reals, però falta la clau API. Continuo amb càlcul aproximat.", "warn");
    lastRoutingInfo = "Càlcul aproximat; falta clau API";
    return enriched.map(s => ({ ...s, real_route: false, route_source: "aproximat" }));
  }

  const sortBy = document.getElementById("sortBy").value;
  const metric = sortBy === "distance" ? "distance" : "time";

  const withCoords = enriched.filter(s =>
    Number.isFinite(Number(s.lat)) &&
    Number.isFinite(Number(s.lon)) &&
    Number.isFinite(Number(origin.lat)) &&
    Number.isFinite(Number(origin.lon))
  );

  const candidates = [...withCoords]
    .sort((a,b) => a[metric] - b[metric])
    .slice(0, Math.min(candidateLimit, withCoords.length));

  if (!candidates.length) {
    routeStatus("No hi ha candidats amb coordenades vàlides per calcular ruta real.", "error");
    lastRoutingInfo = "Càlcul aproximat; sense coordenades vàlides";
    return enriched.map(s => ({ ...s, real_route: false, route_source: "aproximat" }));
  }

  routeStatus(`Calculant rutes reals ORS per ${candidates.length} candidats propers...`, "warn");
  setStatus(`Calculant rutes reals amb OpenRouteService per ${candidates.length} candidats...`, "loading");

  const locations = [[Number(origin.lon), Number(origin.lat)], ...candidates.map(s => [Number(s.lon), Number(s.lat)])];
  const payload = {
    locations,
    sources: [0],
    destinations: candidates.map((_, i) => i + 1),
    metrics: ["distance", "duration"],
    units: "km"
  };

  try {
    const response = await fetch(`${ORS_BASE_MATRIX_URL}/${profile}`, {
      method: "POST",
      headers: {
        "Authorization": apiKey,
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errText.slice(0, 220)}`);
    }

    const data = await response.json();
    const distances = data.distances && data.distances[0] ? data.distances[0] : [];
    const durations = data.durations && data.durations[0] ? data.durations[0] : [];

    const routeMap = new Map();
    let okCount = 0;

    candidates.forEach((s, i) => {
      const d = distances[i];
      const sec = durations[i];
      if (typeof d === "number" && typeof sec === "number" && isFinite(d) && isFinite(sec)) {
        okCount++;
        routeMap.set(s.id || `${s.nom}-${s.municipi}`, {
          distance: Math.round(d * 10) / 10,
          time: Math.max(1, Math.round(sec / 60)),
          real_route: true,
          route_source: "real ORS"
        });
      }
    });

    const merged = enriched.map(s => {
      const key = s.id || `${s.nom}-${s.municipi}`;
      if (routeMap.has(key)) return { ...s, ...routeMap.get(key), ...makeRouteMeta(origin, s) };
      return { ...s, real_route: false, route_source: "aproximat", ...makeRouteMeta(origin, s) };
    });

    lastRealRouteCount = okCount;
    lastRoutingInfo = `Rutes reals ORS aplicades a ${okCount} candidats propers`;
    routeStatus(`Rutes reals aplicades: ${okCount}/${candidates.length} candidats. Origen: ${origin.manual_map_origin ? "punt exacte del mapa" : (origin.exact_origin ? "adreça exacta" : "punt aproximat del municipi")}. La resta continua amb càlcul aproximat.`, okCount ? "ok" : "warn");
    return merged;
  } catch (err) {
    routeStatus("ORS no ha pogut calcular les rutes. Es manté el càlcul aproximat. Error: " + err.message, "error");
    alert("No s'han pogut calcular les rutes reals. Continuo amb el càlcul aproximat. Error: " + err.message);
    lastRoutingInfo = "Càlcul aproximat; ORS ha fallat";
    return enriched.map(s => ({ ...s, real_route: false, route_source: "aproximat" }));
  }
}


function applySchoolFilter(list) {
  const filter = document.getElementById("schoolType").value;
  return list.filter(s => {
    if (filter === "all") return true;
    if (filter === "ordinary") return !s.rural && !s.maxima_complexitat;
    if (filter === "rural") return s.rural || s.zer;
    if (filter === "rural_zer") return s.zer;
    if (filter === "max_complexity") return s.maxima_complexitat;
    if (filter === "exclude_max") return !s.maxima_complexitat;
    return true;
  });
}

function sortRows(rows) {
  const sortBy = document.getElementById("sortBy").value;
  return rows.sort((a,b) => {
    const v = sortBy === "distance" ? "distance" : "time";
    if (a[v] !== b[v]) return a[v] - b[v];
    return (a.nom || a.municipi || a.comarca || "").localeCompare(b.nom || b.municipi || b.comarca || "");
  });
}

function enrichSchools(origin) {
  return applySchoolFilter(schools).map(s => {
    const route = estimateRoute(origin, s);
    return { ...s, distance: route.distance, time: route.time, real_route: false, route_source: "aproximat", ...makeRouteMeta(origin, s) };
  });
}

function buildMunicipalities(enriched) {
  const map = new Map();
  const metric = document.getElementById("sortBy").value === "distance" ? "distance" : "time";
  enriched.forEach(s => {
    if (!map.has(s.municipi)) {
      map.set(s.municipi, {
        municipi: s.municipi,
        comarca: s.comarca,
        distance: s.distance,
        time: s.time,
        escoles: 0,
        rural_count: 0,
        zer_count: 0,
        max_count: 0,
        confirmed_count: 0,
        public_count: 0,
        escola_mes_propera: s.nom,
        real_route: !!s.real_route,
        route_source: s.route_source || "aproximat",
        route_check_url: s.route_check_url || "",
        origin_lat: s.origin_lat,
        origin_lon: s.origin_lon,
        dest_lat: s.dest_lat || s.lat,
        dest_lon: s.dest_lon || s.lon,
        escoles_detall: []
      });
    }
    const m = map.get(s.municipi);
    m.escoles += 1;
    if (s.rural) m.rural_count += 1;
    if (s.zer) m.zer_count += 1;
    if (s.maxima_complexitat) m.max_count += 1;
    if (s.infantilPrimariaConfirmed) m.confirmed_count += 1;
    if (s.publicConfirmed) m.public_count += 1;

    m.escoles_detall.push({
      nom: s.nom,
      codi: s.id || "",
      distance: s.distance,
      time: s.time,
      real_route: !!s.real_route,
      route_source: s.route_source || "aproximat",
      route_check_url: s.route_check_url || "",
      origin_lat: s.origin_lat,
      origin_lon: s.origin_lon,
      dest_lat: s.dest_lat || s.lat,
      dest_lon: s.dest_lon || s.lon,
      rural: s.rural,
      zer: s.zer,
      nom_zer: s.nom_zer || "",
      zer_municipis: s.zer_municipis || [],
      maxima_complexitat: s.maxima_complexitat,
      infantilPrimariaConfirmed: s.infantilPrimariaConfirmed,
      publicConfirmed: s.publicConfirmed,
      estudis: s.estudis || "",
      adreca: s.adreca || ""
    });

    if (s[metric] < m[metric]) {
      m.distance = s.distance;
      m.time = s.time;
      m.escola_mes_propera = s.nom;
      m.real_route = !!s.real_route;
      m.route_source = s.route_source || "aproximat";
      m.route_check_url = s.route_check_url || "";
      m.origin_lat = s.origin_lat;
      m.origin_lon = s.origin_lon;
      m.dest_lat = s.dest_lat || s.lat;
      m.dest_lon = s.dest_lon || s.lon;
    }
  });

  Array.from(map.values()).forEach(m => {
    m.escoles_detall.sort((a,b) => {
      if (a[metric] !== b[metric]) return a[metric] - b[metric];
      return a.nom.localeCompare(b.nom);
    });
  });

  return Array.from(map.values());
}

function badge(text, cls="") {
  return `<span class="badge ${cls}">${text}</span>`;
}

function renderSchoolDetailsForMunicipality(m) {
  if (!m.escoles_detall || !m.escoles_detall.length) return "";

  const rows = m.escoles_detall.map(s => {
    const tags = [
      s.rural ? badge("Rural/ZER", "yes compact") : badge("Ordinària", "no compact"),
      s.zer ? badge("ZER", "yes compact") : "",
      s.maxima_complexitat ? badge("Màx. complexitat", "warn compact") : "",
      s.infantilPrimariaConfirmed ? badge("Inf+Prim", "ok compact") : badge("Inf/Prim pendent", "pending compact")
    ].filter(Boolean).join(" ");

    let zerLine = "";
    let maxLine = "";
    if (s.maxima_complexitat) {
      maxLine = `<div class="max-line"><strong>Màxima complexitat</strong>: ${s.max_complexity_review || "Revisable"}<br>${s.max_complexity_source || "DOGC núm. 9282 / Resolució EDF/3852/2024, annex 3"}</div>`;
    }
    if (s.zer) {
      const zerName = s.nom_zer && s.nom_zer !== "ZER detectada al directori" ? s.nom_zer : "ZER detectada";
      const municipis = s.zer_municipis && s.zer_municipis.length ? s.zer_municipis.join(", ") : "municipis pendents";
      zerLine = `<div class="zer-line"><strong>${zerName}</strong>: ${municipis}</div>`;
    }

    return `<tr>
      <td><strong>${s.nom}</strong>${zerLine}${maxLine}</td>
      <td>${tags}</td>
      <td><span class="route-cell-block"><span class="route-number">${s.time} min</span><span class="route-source ${s.real_route ? "real" : "approx"}">${s.real_route ? "real ORS" : "aprox."}</span>${renderRouteCheck(s)}</span></td>
      <td><span class="route-number">${s.distance} km</span><span class="route-source ${s.real_route ? "real" : "approx"}">${s.real_route ? "real ORS" : "aprox."}</span></td>
      <td>${s.codi || ""}</td>
    </tr>`;
  }).join("");

  return `<details class="pro-detail">
    <summary>Veure centres del municipi (${m.escoles})</summary>
    <div class="pro-detail-panel">
      <table class="inner-centres">
        <thead>
          <tr>
            <th>Centre</th>
            <th>Tipologia</th>
            <th>Temps</th>
            <th>Distància</th>
            <th>Codi</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </details>`;
}

function renderMainTable(rows, mode) {
  const container = document.getElementById("mainTable");
  if (!rows.length) {
    container.className = "table-wrap empty";
    container.innerHTML = schools.length ? "No hi ha resultats amb aquests filtres." : "El CSV s'ha llegit, però encara no s'ha detectat cap escola. Mira el diagnòstic de dades.";
    return;
  }
  container.className = "table-wrap";
  let html = "";
  if (mode === "schools") {
    html += `<table><thead><tr>
      <th>Ordre</th><th>Codi</th><th>Escola</th><th>Municipi</th><th>Comarca</th><th>Estudis</th><th>Distància</th><th>Temps</th><th>Tipus</th><th>Validació</th><th>Font</th>
    </tr></thead><tbody>`;
    rows.forEach((s, idx) => {
      let zerInfo = "";
      if (s.zer) {
        const zerName = s.nom_zer && s.nom_zer !== "ZER detectada al directori" ? s.nom_zer : "ZER detectada";
        const municipis = s.zer_municipis && s.zer_municipis.length ? s.zer_municipis.join(", ") : "municipis pendents d'afegir amb la taula de ZER";
        zerInfo = `<div class="zer-info"><strong>${zerName}</strong><br>Municipis de la ZER: ${municipis}</div>`;
      }
      const types = [
        s.rural ? badge("Rural/ZER detectada","yes") : badge("Ordinària","no"),
        s.zer ? badge(s.nom_zer,"yes") : "",
        s.maxima_complexitat ? badge("Màxima complexitat","warn") : "",
        zerInfo
      ].join(" ");
      const valid = [
        s.publicConfirmed ? badge("Pública confirmada","yes") : badge("Pública no confirmada","warn"),
        s.infantilPrimariaConfirmed ? badge("Infantil+Primària confirmat","yes") : badge("Inf/Prim no confirmat","warn")
      ].join(" ");
      html += `<tr><td>${idx+1}</td><td>${s.id || ""}</td><td><strong>${s.nom}</strong><br><span class="muted">${s.adreca || ""}</span></td><td>${s.municipi}</td><td>${s.comarca}</td><td>${s.estudis}</td><td><span class="route-number">${s.distance} km</span><span class="route-source ${s.real_route ? "real" : "approx"}">${s.real_route ? "real ORS" : "aprox."}</span></td><td><span class="route-cell-block"><span class="route-number">${s.time} min</span><span class="route-source ${s.real_route ? "real" : "approx"}">${s.real_route ? "real ORS" : "aprox."}</span>${renderRouteCheck(s)}</span></td><td>${types}</td><td>${valid}</td><td>${s.font}</td></tr>`;
    });
    html += `</tbody></table>`;
  } else {
    html += `<table class="pro-table"><thead><tr>
      <th>Ordre</th><th>Municipi</th><th>Centres</th><th>Centre més proper</th><th>Millor trajecte</th><th>Detall</th>
    </tr></thead><tbody>`;
    rows.forEach((m, idx) => {
      const types = [
        m.rural_count ? badge(`${m.rural_count} rural/ZER`, "yes") : "",
        m.zer_count ? badge(`${m.zer_count} amb ZER`, "yes") : "",
        m.max_count ? badge(`${m.max_count} màx. complexitat`, "warn") : ""
      ].join(" ") || badge("Ordinàries","no");
      const centreTags = [
        `${m.confirmed_count} Inf+Prim`,
        m.zer_count ? `${m.zer_count} amb ZER` : "",
        m.rural_count && !m.zer_count ? `${m.rural_count} rural/ZER` : ""
      ].filter(Boolean);

      html += `<tr>
        <td class="pro-center">${idx+1}</td>
        <td class="pro-main-cell">
          <span class="pro-municipality">${m.municipi}</span>
          <span class="pro-sub">${m.comarca}</span>
        </td>
        <td>
          <span class="pro-count">${m.escoles}</span>
          <span class="pro-sub">${centreTags.join(" · ")}</span>
        </td>
        <td><strong>${m.escola_mes_propera}</strong></td>
        <td>
          <span class="pro-route">${m.time} min</span>
          <span class="pro-sub">${m.distance} km · ${m.real_route ? "real ORS" : "aprox."}</span>
          ${renderRouteCheck(m)}
        </td>
        <td class="pro-detail-cell">${renderSchoolDetailsForMunicipality(m)}</td>
      </tr>`;
    });
    html += `</tbody></table>`;
  }
  container.innerHTML = html;
}

function buildComarques(origin) {
  return COMARQUES.map(c => {
    const route = estimateRoute(origin, c);
    return { ...c, distance: route.distance, time: route.time };
  });
}

function renderComarques(rows) {
  const block = document.getElementById("comarquesBlock");
  const container = document.getElementById("comarquesTable");
  if (!document.getElementById("includeComarques").checked) {
    block.style.display = "none";
    return;
  }
  block.style.display = "block";
  if (!rows.length) {
    container.className = "table-wrap empty";
    container.innerHTML = "Encara no hi ha resultats.";
    return;
  }
  container.className = "table-wrap";
  let html = `<table><thead><tr><th>Ordre</th><th>Comarca</th><th>Capital usada com a referència</th><th>Distància</th><th>Temps</th></tr></thead><tbody>`;
  rows.forEach((c, idx) => {
    html += `<tr><td>${idx+1}</td><td><strong>${c.comarca}</strong></td><td>${c.capital}</td><td>${c.distance} km</td><td>${c.time} min</td></tr>`;
  });
  html += `</tbody></table>`;
  container.innerHTML = html;
}


function getCoordinateOrigin() {
  const combined = parseCombinedCoords(document.getElementById("coordsCombined")?.value);
  if (!combined) return null;
  return {
    name: "Coordenades de casa",
    lat: combined.lat,
    lon: combined.lon,
    label: "Coordenades exactes de casa",
    exact_origin: true,
    manual_map_origin: true,
    fallback: false,
    geocode_warning: ""
  };
}


async function createList() {
  let origin = getCoordinateOrigin();
  if (!origin) {
    setStatus("Enganxa primer les coordenades exactes de casa, per exemple: 40.81612, 0.40542", "error");
    const status = document.getElementById("mapPointStatus");
    if (status) {
      status.className = "route-status error";
      status.textContent = "Falten coordenades vàlides. Format recomanat: 40.81612, 0.40542";
    }
    return;
  }
  const mode = document.getElementById("listMode").value;
  const limit = Math.min(parseInt(document.getElementById("limit").value, 10), 60);
  lastMode = mode;

  let enriched = enrichSchools(origin);
  enriched = await applyRealRoutesIfRequested(origin, enriched);
  enriched = sortRows(enriched);
  let mainRows = mode === "schools" ? enriched : sortRows(buildMunicipalities(enriched));
  mainRows = mainRows.slice(0, limit);
  lastMainRows = mainRows;

  lastComarcaRows = sortRows(buildComarques(origin));

  renderMainTable(mainRows, mode);
  renderComarques(lastComarcaRows);

  const fallbackMsg = origin.fallback ? " No s'ha reconegut l'origen i s'ha fet servir una referència aproximada." : "";
  const geocodeMsg = origin.geocode_warning ? " " + origin.geocode_warning : "";
  const modeMsg = tolerantUsed ? " Mode tolerant activat." : "";
  document.getElementById("summary").textContent =
    `Origen: ${origin.manual_map_origin ? "Coordenades exactes de casa" : (origin.exact_origin ? origin.label : origin.name)}. ${mainRows.length} resultats principals mostrats. Escoles base detectades: ${schools.length}. Límit: ${limit}. ${lastRoutingInfo}.${modeMsg}` + fallbackMsg + geocodeMsg;
}

function csvEscape(value) {
  const v = value === undefined || value === null ? "" : String(value);
  return `"${v.replaceAll('"','""')}"`;
}

function buildCsv() {
  const lines = [];
  lines.push(["LLISTA PRINCIPAL"].map(csvEscape).join(";"));
  if (lastMode === "schools") {
    lines.push(["Ordre","Codi","Escola","Municipi","Comarca","Adreça","Estudis","Distància km","Temps min","Tipus ruta","Enllaç comprovació ruta","Coords origen","Coords destí","Rural/ZER detectada","ZER","Municipis ZER","Màxima complexitat","Pública confirmada","Infantil+Primària confirmat","Font"].map(csvEscape).join(";"));
    lastMainRows.forEach((s, idx) => {
      lines.push([idx+1,s.id,s.nom,s.municipi,s.comarca,s.adreca,s.estudis,s.distance,s.time,s.real_route ? "Real ORS" : "Aproximada",s.route_check_url || "",`${formatCoord(s.origin_lat)}, ${formatCoord(s.origin_lon)}`,`${formatCoord(s.dest_lat)}, ${formatCoord(s.dest_lon)}`,s.rural ? "Sí":"No",s.zer ? "Sí":"No",(s.zer_municipis || []).join(", "),s.maxima_complexitat ? "Sí":"Pendent",s.publicConfirmed ? "Sí":"No",s.infantilPrimariaConfirmed ? "Sí":"No",s.font].map(csvEscape).join(";"));
    });
  } else {
    lines.push(["Ordre","Municipi","Comarca","Nombre escoles","Detall escoles","Confirmades Inf+Prim","Escola referència","Distància km","Temps min","Tipus ruta","Enllaç comprovació ruta","Coords origen","Coords destí","Rurals/ZER","Amb ZER","Màxima complexitat"].map(csvEscape).join(";"));
    lastMainRows.forEach((m, idx) => {
      const detail = (m.escoles_detall || []).map(s => {
        const tipus = [
          s.rural ? "Rural/ZER" : "Ordinària",
          s.zer ? "ZER" : "",
          s.maxima_complexitat ? "Màx. complexitat" : "Màx. complexitat pendent",
          s.infantilPrimariaConfirmed ? "Inf+Prim confirmat" : "Inf/Prim no confirmat"
        ].filter(Boolean).join(" · ");
        const zerMunicipis = s.zer && s.zer_municipis && s.zer_municipis.length ? `; municipis ZER: ${s.zer_municipis.join(", ")}` : "";
        return `${s.nom} (${tipus}; ${s.time} min; ${s.distance} km${zerMunicipis})`;
      }).join(" | ");
      lines.push([idx+1,m.municipi,m.comarca,m.escoles,detail,m.confirmed_count,m.escola_mes_propera,m.distance,m.time,m.real_route ? "Real ORS" : "Aproximada",m.route_check_url || "",`${formatCoord(m.origin_lat)}, ${formatCoord(m.origin_lon)}`,`${formatCoord(m.dest_lat)}, ${formatCoord(m.dest_lon)}`,m.rural_count,m.zer_count,m.max_count || "Pendent"].map(csvEscape).join(";"));
    });
  }

  if (document.getElementById("includeComarques").checked) {
    lines.push("");
    lines.push(["LLISTA COMPLEMENTÀRIA DE COMARQUES"].map(csvEscape).join(";"));
    lines.push(["Ordre","Comarca","Capital referència","Distància km","Temps min"].map(csvEscape).join(";"));
    lastComarcaRows.forEach((c, idx) => {
      lines.push([idx+1,c.comarca,c.capital,c.distance,c.time].map(csvEscape).join(";"));
    });
  }
  return lines.join("\n");
}

function exportCsv() {
  if (!lastMainRows.length) createList();
  const csv = buildCsv();
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "llista-docent-v5-11.csv";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function copyResults() {
  if (!lastMainRows.length) createList();
  try {
    await navigator.clipboard.writeText(buildCsv());
    alert("Resultats copiats. Els pots enganxar a Excel o en un document.");
  } catch (e) {
    alert("No s'ha pogut copiar automàticament. Prova l'exportació CSV.");
  }
}

function updateDebug() {
  const box = document.getElementById("debugBox");
  const municipalities = new Set(schools.map(s => s.municipi)).size;
  const zer = schools.filter(s => s.zer).length;
  const confirmed = schools.filter(s => s.infantilPrimariaConfirmed).length;
  const publicConfirmed = schools.filter(s => s.publicConfirmed).length;

  const rawSample = rawRows.slice(0, 5).map((r, idx) => {
    const name = findSchoolName(r);
    const muni = findMunicipi(r);
    const comarca = findComarca(r);
    const studies = extractStudies(r);
    const isPub = isPublicRow(r);
    const latlon = detectLatLon(r);
    return `${idx+1}) nom: ${name || "(no detectat)"} · municipi: ${muni || "(no detectat)"} · comarca: ${comarca || "(no detectada)"} · públic: ${isPub ? "sí":"no"} · coords: ${latlon ? "sí":"no"} · estudis: ${studies || "(no detectats)"}`;
  }).join("\n");

  const sample = schools.slice(0, 10).map(s => `- ${s.id || ""} · ${s.nom} · ${s.municipi} · públic=${s.publicConfirmed ? "sí":"no"} · infprim=${s.infantilPrimariaConfirmed ? "sí":"no"} · ${s.estudis}`).join("\n");

  box.textContent =
`Versió: v5.11 · designed by Jusepetdepona
Mode tolerant activat: ${tolerantUsed ? "sí" : "no"}
Separador detectat: ${lastDelimiter}
Columnes detectades: ${detectedHeaders.length}
Primeres columnes: ${detectedHeaders.slice(0, 40).join(" | ")}

Files CSV llegides: ${rawRows.length}
Escoles detectades: ${schools.length}
Públiques confirmades: ${publicConfirmed}
Infantil+Primària confirmades: ${confirmed}
Municipis amb centres detectats: ${municipalities}
ZER detectades per text: ${zer}
Agrupacions ZER carregades: ${Object.keys(zerGroups).length}
Centres de màxima complexitat carregats: ${maxComplexityCodes.size}
Últim càlcul de rutes: ${lastRoutingInfo}

Mostra de files brutes:
${rawSample || "Sense dades"}

Mostra de centres filtrats:
${sample || "Sense centres filtrats"}`;
}


function loadPreloadedData() {
  try {
    if (typeof PRELOADED_CENTRES_CSV === "undefined") throw new Error("No hi ha PRELOADED_CENTRES_CSV");
    const objects = rowObjectsFromCSV(PRELOADED_CENTRES_CSV);
    buildSchools(objects);
    let zerCount = 0;
    let maxCount = 0;
    if (typeof PRELOADED_ZER_CSV !== "undefined") zerCount = loadZerTableFromText(PRELOADED_ZER_CSV);
    if (typeof PRELOADED_MAX_COMPLEXITY_CSV !== "undefined") maxCount = loadMaxComplexityTableFromText(PRELOADED_MAX_COMPLEXITY_CSV);
    const mode = tolerantUsed ? " S'ha activat el mode tolerant." : "";
    setStatus(`Dades precarregades: ${rawRows.length} files del directori, ${schools.length} escoles detectades, ${zerCount} ZER i ${maxComplexityCodes.size} codis de màxima complexitat oficial revisable.${mode}`, "ok");
    createList();
  } catch (err) {
    setStatus("No s'han pogut carregar les dades precarregades: " + err.message, "error");
    updateDebug();
  }
}

document.getElementById("loadOfficialBtn").addEventListener("click", loadOfficial);
document.getElementById("csvFile").addEventListener("change", e => {
  const file = e.target.files[0];
  if (file) loadManualFile(file);
});
document.getElementById("zerFile").addEventListener("change", e => {
  const file = e.target.files[0];
  if (file) loadManualZerFile(file);
});
document.getElementById("maxFile").addEventListener("change", e => {
  const file = e.target.files[0];
  if (file) loadManualMaxFile(file);
});
document.getElementById("createBtn").addEventListener("click", createList);
document.getElementById("exportBtn").addEventListener("click", exportCsv);
document.getElementById("copyBtn").addEventListener("click", copyResults);
document.getElementById("includeComarques").addEventListener("change", () => renderComarques(lastComarcaRows));
document.getElementById("includeInstitutEscola").addEventListener("change", () => {
  if (rawRows.length) {
    buildSchools(rawRows);
    createList();
  }
});
document.getElementById("strictInfantilPrimary").addEventListener("change", () => {
  if (rawRows.length) {
    buildSchools(rawRows);
    createList();
  }
});
document.getElementById("useRealRoutes").addEventListener("change", () => {
  if (schools.length) createList();
});
document.getElementById("orsCandidateLimit")?.addEventListener("change", () => {
  if (schools.length && document.getElementById("useRealRoutes")?.checked) createList();
});
document.getElementById("routeProfile")?.addEventListener("change", () => {
  if (schools.length && document.getElementById("useRealRoutes")?.checked) createList();
});
document.getElementById("saveApiKeyBtn")?.addEventListener("click", () => {
  const key = (document.getElementById("orsApiKey")?.value || "").trim();
  if (!key) {
    alert("No hi ha cap clau per desar.");
    return;
  }
  localStorage.setItem("llistaDocentOrsApiKey", key);
  alert("Clau API desada només en aquest navegador.");
});
document.getElementById("clearApiKeyBtn")?.addEventListener("click", () => {
  localStorage.removeItem("llistaDocentOrsApiKey");
  const input = document.getElementById("orsApiKey");
  if (input) input.value = "";
  alert("Clau API esborrada d'aquest navegador.");
});

const savedOrsKey = localStorage.getItem("llistaDocentOrsApiKey");
if (savedOrsKey && document.getElementById("orsApiKey")) {
  document.getElementById("orsApiKey").value = savedOrsKey;
}


document.addEventListener("DOMContentLoaded", () => {

  document.getElementById("useMyLocationBtn")?.addEventListener("click", () => {
    useBrowserLocation();
  });

  document.getElementById("openGoogleMapsBtn")?.addEventListener("click", () => {
    openExternalMap("google");
  });

  document.getElementById("openOpenStreetMapBtn")?.addEventListener("click", () => {
    openExternalMap("osm");
  });

  document.getElementById("homeInput")?.addEventListener("change", () => {
    centerMapOnTown();
  });

  document.getElementById("clearMapPointBtn")?.addEventListener("click", () => {
    clearMapPoint();
  });

  document.getElementById("coordsCombined")?.addEventListener("change", () => {
    const ok = applyCombinedCoords();
    const status = document.getElementById("mapPointStatus");
    if (!ok && status) {
      status.className = "route-status warn";
      status.textContent = "No he pogut interpretar les coordenades. Prova un format com: 40.81612, 0.40542";
    }
  });

  document.getElementById("coordsCombined")?.addEventListener("paste", () => {
    setTimeout(() => applyCombinedCoords(), 50);
  });

  document.getElementById("manualLat")?.addEventListener("change", () => {
    const lat = parseCoordValue(document.getElementById("manualLat")?.value);
    const lon = parseCoordValue(document.getElementById("manualLon")?.value);
    if (Number.isFinite(lat) && Number.isFinite(lon)) setMapPoint(lat, lon, "inputs");
  });

  document.getElementById("manualLon")?.addEventListener("change", () => {
    const lat = parseCoordValue(document.getElementById("manualLat")?.value);
    const lon = parseCoordValue(document.getElementById("manualLon")?.value);
    if (Number.isFinite(lat) && Number.isFinite(lon)) setMapPoint(lat, lon, "inputs");
  });
});


loadPreloadedData();







/* v5.11 · ruta Google Maps */
function buildGoogleMapsRouteUrl(item) {
  const origin = typeof getCoordinateOrigin === "function" ? getCoordinateOrigin() : null;
  if (!origin || !Number.isFinite(Number(origin.lat)) || !Number.isFinite(Number(origin.lon))) return "#";

  const lat = Number(item.lat);
  const lon = Number(item.lon);
  let destination = "";

  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    destination = `${lat},${lon}`;
  } else {
    destination = [item.nom || item.escola_mes_propera || "", item.municipi || "", item.comarca || "", "Catalunya"]
      .filter(Boolean)
      .join(", ");
  }

  return "https://www.google.com/maps/dir/?api=1"
    + "&origin=" + encodeURIComponent(`${origin.lat},${origin.lon}`)
    + "&destination=" + encodeURIComponent(destination)
    + "&travelmode=driving";
}

function mapsButton(item) {
  return `<a class="maps-btn" href="${buildGoogleMapsRouteUrl(item)}" target="_blank" rel="noopener">Obrir ruta</a>`;
}



/* v5.11 · botó per aconseguir clau ORS */
function openOrsApiKeyPage() {
  window.open("https://openrouteservice.org/log-in/", "_blank", "noopener");
}



/* v5.11 · botó Maps també amb destí de text */
function mapsButtonFromText(destinationText) {
  const origin = typeof getCoordinateOrigin === "function" ? getCoordinateOrigin() : null;
  if (!origin || !Number.isFinite(Number(origin.lat)) || !Number.isFinite(Number(origin.lon))) return "";
  const destination = String(destinationText || "").trim();
  if (!destination) return "";
  const url = "https://www.google.com/maps/dir/?api=1"
    + "&origin=" + encodeURIComponent(`${origin.lat},${origin.lon}`)
    + "&destination=" + encodeURIComponent(destination)
    + "&travelmode=driving";
  return `<a class="maps-btn" href="${url}" target="_blank" rel="noopener">Obrir ruta</a>`;
}
