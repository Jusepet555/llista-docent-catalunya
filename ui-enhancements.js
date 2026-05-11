/*
Llista Docent Catalunya · v5.11
ui-enhancements.js
Millores visuals i comportament de la vista per municipis.
Separat del nucli per continuar refinant sense embolicar la lògica principal.
*/

(function () {
  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // v4.13: el desplegable ja és només per dades oficials en l'HTML.
  function setupOfficialCollapse() {
    const d = document.querySelector(".official-data-details");
    if (!d) return;
    const saved = localStorage.getItem("officialDataOpen");
    if (saved !== null) d.open = saved === "1";
    d.addEventListener("toggle", () => {
      localStorage.setItem("officialDataOpen", d.open ? "1" : "0");
    });
  }

  // Coordenades visibles igual de simples que a v4.11.
  function improveCoordinateField() {
    const label = document.querySelector('label[for="coordsCombined"]');
    if (label) label.textContent = "Coordenades exactes de casa";
    const input = document.getElementById("coordsCombined");
    if (input) input.placeholder = "Ex.: 40.81612, 0.40542";
  }

  // Mantinc internament una lectura una mica més flexible, però sense complicar la interfície.
  window.parseCombinedCoords = function (text) {
    const raw = String(text || "").trim();
    if (!raw) return null;

    function valid(lat, lon) {
      return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    }

    function pair(a, b) {
      const lat = Number(String(a).replace(",", "."));
      const lon = Number(String(b).replace(",", "."));
      return valid(lat, lon) ? { lat, lon } : null;
    }

    let m = raw.match(/!3d(-?\d+(?:[.,]\d+)?)!4d(-?\d+(?:[.,]\d+)?)/);
    if (m) return pair(m[1], m[2]);

    m = raw.match(/@(-?\d+(?:[.,]\d+)?),(-?\d+(?:[.,]\d+)?)/);
    if (m) return pair(m[1], m[2]);

    m = raw.match(/(-?\d+(?:[.,]\d+)?)\s*[,;]\s*(-?\d+(?:[.,]\d+)?)/);
    if (m) return pair(m[1], m[2]);

    return null;
  };

  window.renderSchoolDetailsForMunicipality = function (m) {
    if (!m || !m.escoles_detall || !m.escoles_detall.length) return "";

    const items = m.escoles_detall.map((s, idx) => {
      const tags = [
        s.rural ? badge("Rural/ZER", "yes compact") : badge("Ordinària", "no compact"),
        s.zer ? badge("ZER", "yes compact") : "",
        s.maxima_complexitat ? badge("Màx. complexitat", "warn compact") : "",
        s.infantilPrimariaConfirmed ? badge("Inf+Prim", "ok compact") : ""
      ].filter(Boolean).join("");

      const zerLine = s.zer && s.zer_municipis && s.zer_municipis.length
        ? `<div class="centre-index-extra"><strong>Municipis de la ZER:</strong> ${esc(s.zer_municipis.join(", "))}</div>`
        : "";

      const routeCheck = typeof renderRouteCheck === "function" ? renderRouteCheck(s) : "";
      const verified = s.route_verified ? `<span class="route-verified-badge">verificat</span>` : "";

      return `
        <li class="centre-index-item">
          <span class="centre-index-number">${idx + 1}</span>
          <div>
            <div class="centre-index-title">${esc(s.nom)}</div>
            <div class="centre-index-tags">${tags}</div>
            <div class="centre-index-meta">
              <span><strong>Temps:</strong> ${esc(s.time)} min ${verified}</span>
              <span><strong>Distància:</strong> ${esc(s.distance)} km</span>
              <span><strong>Codi:</strong> ${esc(s.codi || s.id || "")}</span>
            </div>
            ${zerLine}
            <div class="centre-index-route">${routeCheck}</div>
          </div>
        </li>
      `;
    }).join("");

    return `<details class="pro-detail">
      <summary>Veure centres del municipi (${m.escoles})</summary>
      <div class="pro-detail-panel">
        <ol class="centre-index">${items}</ol>
      </div>
    </details>`;
  };

  window.applyRealRoutesIfRequested = async function (origin, enriched) {
    lastRoutingInfo = "Càlcul aproximat";
    lastRealRouteCount = 0;

    const statusEl = document.getElementById("routeStatus");
    function routeStatus(text, cls) {
      if (!statusEl) return;
      statusEl.className = "route-status " + (cls || "muted");
      statusEl.textContent = text;
    }

    const useReal = document.getElementById("useRealRoutes")?.checked;
    const apiKey = (document.getElementById("orsApiKey")?.value || "").trim();
    const profile = document.getElementById("routeProfile")?.value || "driving-car";
    const candidateLimit = Math.min(parseInt(document.getElementById("orsCandidateLimit")?.value || "120", 10), 200);

    if (!useReal) {
      routeStatus("Rutes reals no activades. S'està fent servir càlcul aproximat.", "warn");
      return enriched.map(s => ({ ...s, real_route: false, route_source: "aproximat", route_verified: false }));
    }

    if (!apiKey) {
      routeStatus("Has activat rutes reals, però falta la clau API. Continuo amb càlcul aproximat.", "warn");
      lastRoutingInfo = "Càlcul aproximat; falta clau API";
      return enriched.map(s => ({ ...s, real_route: false, route_source: "aproximat", route_verified: false }));
    }

    const metric = document.getElementById("sortBy")?.value === "distance" ? "distance" : "time";
    const withCoords = enriched.filter(s =>
      Number.isFinite(Number(s.lat)) &&
      Number.isFinite(Number(s.lon)) &&
      Number.isFinite(Number(origin.lat)) &&
      Number.isFinite(Number(origin.lon))
    );

    const candidates = [...withCoords]
      .sort((a, b) => Number(a[metric]) - Number(b[metric]))
      .slice(0, Math.min(candidateLimit, withCoords.length));

    if (!candidates.length) {
      routeStatus("No hi ha candidats amb coordenades vàlides per calcular rutes reals.", "error");
      lastRoutingInfo = "Càlcul aproximat; sense coordenades vàlides";
      return enriched.map(s => ({ ...s, real_route: false, route_source: "aproximat", route_verified: false }));
    }

    routeStatus(`Calculant rutes reals ORS per ${candidates.length} candidats...`, "warn");
    if (typeof setStatus === "function") setStatus(`Calculant rutes reals ORS per ${candidates.length} candidats...`, "loading");

    const payload = {
      locations: [[Number(origin.lon), Number(origin.lat)], ...candidates.map(s => [Number(s.lon), Number(s.lat)])],
      sources: [0],
      destinations: candidates.map((_, i) => i + 1),
      metrics: ["distance", "duration"],
      units: "km"
    };

    const matrixUrl = `${ORS_BASE_MATRIX_URL}/${profile}`;

    try {
      const response = await fetch(matrixUrl, {
        method: "POST",
        headers: {
          "Authorization": apiKey,
          "Content-Type": "application/json",
          "Accept": "application/json"
        },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const t = await response.text();
        throw new Error(`HTTP ${response.status}: ${t.slice(0, 180)}`);
      }

      const data = await response.json();
      const distances = data?.distances?.[0] || [];
      const durations = data?.durations?.[0] || [];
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
            route_verified: false,
            route_source: "real ORS",
            ...(typeof makeRouteMeta === "function" ? makeRouteMeta(origin, s) : {})
          });
        }
      });

      let merged = enriched.map(s => {
        const key = s.id || `${s.nom}-${s.municipi}`;
        return routeMap.has(key)
          ? { ...s, ...routeMap.get(key) }
          : { ...s, real_route: false, route_verified: false, route_source: "aproximat", ...(typeof makeRouteMeta === "function" ? makeRouteMeta(origin, s) : {}) };
      });

      const limit = Math.min(parseInt(document.getElementById("limit")?.value || "60", 10), 60);
      const verifyCount = Math.min(limit, 10);
      const toVerify = [...merged]
        .filter(s => s.real_route)
        .sort((a, b) => Number(a[metric]) - Number(b[metric]))
        .slice(0, verifyCount);

      const verifyMap = new Map();
      let verifiedCount = 0;

      for (const s of toVerify) {
        try {
          const url = `https://api.openrouteservice.org/v2/directions/${profile}?start=${Number(origin.lon)},${Number(origin.lat)}&end=${Number(s.lon)},${Number(s.lat)}`;
          const r = await fetch(url, { headers: { "Authorization": apiKey, "Accept": "application/json" } });
          if (!r.ok) continue;
          const jd = await r.json();
          const summary = jd?.routes?.[0]?.summary;
          if (!summary) continue;
          verifiedCount++;
          verifyMap.set(s.id || `${s.nom}-${s.municipi}`, {
            distance: Math.round((summary.distance / 1000) * 10) / 10,
            time: Math.max(1, Math.round(summary.duration / 60)),
            real_route: true,
            route_verified: true,
            route_source: "real ORS verificat"
          });
        } catch (e) {}
      }

      if (verifyMap.size) {
        merged = merged.map(s => {
          const key = s.id || `${s.nom}-${s.municipi}`;
          return verifyMap.has(key) ? { ...s, ...verifyMap.get(key) } : s;
        });
      }

      lastRealRouteCount = okCount;
      lastRoutingInfo = `Rutes reals ORS aplicades a ${okCount} candidats. ${verifiedCount} primers resultats verificats.`;
      routeStatus(`Rutes reals aplicades a ${okCount} candidats. ${verifiedCount} primers resultats verificats amb ORS Directions.`, "ok");

      return merged;
    } catch (err) {
      routeStatus("ORS no ha pogut calcular les rutes. Es manté el càlcul aproximat. Error: " + err.message, "error");
      lastRoutingInfo = "Càlcul aproximat; ORS ha fallat";
      return enriched.map(s => ({ ...s, real_route: false, route_verified: false, route_source: "aproximat" }));
    }
  };

  document.addEventListener("DOMContentLoaded", function () {
    setupOfficialCollapse();
    improveCoordinateField();
  });
})();


(function () {
  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function routeBadge(s) {
    if (s.route_verified) return '<span class="route-verified-badge">verificat</span>';
    return "";
  }

  window.renderMunicipalitySubRows = function (m) {
    const rows = (m.escoles_detall || []).map((s, idx) => {
      const tags = [
        s.rural ? badge("Rural/ZER", "yes compact") : badge("Ordinària", "no compact"),
        s.zer ? badge("ZER", "yes compact") : "",
        s.maxima_complexitat ? badge("Màx. complexitat", "warn compact") : "",
        s.infantilPrimariaConfirmed ? badge("Inf+Prim", "ok compact") : ""
      ].filter(Boolean).join("");

      const zerLine = s.zer && s.zer_municipis && s.zer_municipis.length
        ? `<div class="muni-sub-extra"><strong>Municipis de la ZER:</strong> ${esc(s.zer_municipis.join(", "))}</div>`
        : "";

      const routeCheck = typeof renderRouteCheck === "function" ? renderRouteCheck(s) : "";

      return `
        <li class="muni-subitem">
          <div><span class="muni-subnum">${idx + 1}</span></div>
          <div>
            <div class="muni-subtitle">${esc(s.nom)}</div>
            <div class="muni-subtags">${tags}</div>
            ${zerLine}
          </div>
          <div>
            <div class="muni-sub-label">Temps / Google Maps</div>
            <div class="muni-sub-value"><strong>${esc(s.time)} min</strong> ${routeBadge(s)}</div>
            ${routeCheck}
          </div>
          <div>
            <div class="muni-sub-label">Distància</div>
            <div class="muni-sub-value">${esc(s.distance)} km</div>
          </div>
          <div>
            <div class="muni-sub-label">Codi</div>
            <div class="muni-sub-value">${esc(s.codi || s.id || "")}</div>
          </div>
          <div>
            <div class="muni-sub-label">Tipus ruta</div>
            <div class="muni-sub-value">${s.real_route ? "real ORS" : "aprox."}</div>
          </div>
        </li>
      `;
    }).join("");

    return `<tr class="muni-subrow" data-parent="${esc(m.municipi)}" style="display:none;">
      <td colspan="7">
        <ol class="muni-sublist">${rows}</ol>
      </td>
    </tr>`;
  };

  window.toggleMunicipalityDetails = function (btn) {
    const row = btn.closest("tr");
    if (!row) return;
    const sub = row.nextElementSibling;
    if (!sub || !sub.classList.contains("muni-subrow")) return;

    const isOpen = sub.style.display !== "none";
    sub.style.display = isOpen ? "none" : "table-row";
    row.classList.toggle("is-open", !isOpen);
    btn.textContent = isOpen ? btn.dataset.closedText : "Amaga centres";
  };

  window.renderMainTable = function (rows, mode) {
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
        <th>Ordre</th><th>Codi</th><th>Escola</th><th>Municipi</th><th>Comarca</th><th>Estudis</th><th>Distància</th><th>Temps</th><th>Google Maps</th><th>Tipus</th><th>Validació</th><th>Font</th>
      </tr></thead><tbody>`;

      rows.forEach((s, idx) => {
        let zerInfo = "";
        if (s.zer) {
          const zerName = s.nom_zer && s.nom_zer !== "ZER detectada al directori" ? s.nom_zer : "ZER detectada";
          const municipis = s.zer_municipis && s.zer_municipis.length ? s.zer_municipis.join(", ") : "municipis pendents d'afegir amb la taula de ZER";
          zerInfo = `<div class="zer-info"><strong>${esc(zerName)}</strong><br>Municipis de la ZER: ${esc(municipis)}</div>`;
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

        html += `<tr>
          <td>${idx+1}</td>
          <td>${esc(s.id || "")}</td>
          <td><strong>${esc(s.nom)}</strong><br><span class="muted">${esc(s.adreca || "")}</span></td>
          <td>${esc(s.municipi)}</td>
          <td>${esc(s.comarca)}</td>
          <td>${esc(s.estudis)}</td>
          <td><span class="route-number">${esc(s.distance)} km</span><span class="route-source ${s.real_route ? "real" : "approx"}">${s.real_route ? "real ORS" : "aprox."}</span></td>
          <td><span class="route-cell-block"><span class="route-number">${esc(s.time)} min</span><span class="route-source ${s.real_route ? "real" : "approx"}">${s.real_route ? "real ORS" : "aprox."}</span>${renderRouteCheck(s)}</span></td>
          <td>${types}</td>
          <td>${valid}</td>
          <td>${esc(s.font)}</td>
        </tr>`;
      });

      html += `</tbody></table>`;
    } else {
      html += `<table class="pro-table"><thead><tr>
        <th>Ordre</th><th>Municipi</th><th>Centres</th><th>Centre més proper</th><th>Millor trajecte</th><th>Google Maps</th><th>Detall</th>
      </tr></thead><tbody>`;

      rows.forEach((m, idx) => {
        const centreTags = [
          `${m.confirmed_count} Inf+Prim`,
          m.zer_count ? `${m.zer_count} amb ZER` : "",
          m.rural_count && !m.zer_count ? `${m.rural_count} rural/ZER` : "",
          m.max_count ? `${m.max_count} màx. complexitat` : ""
        ].filter(Boolean);

        const btnText = `Veure centres (${m.escoles})`;

        html += `<tr class="muni-main-row">
          <td class="pro-center">${idx+1}</td>
          <td class="pro-main-cell">
            <span class="pro-municipality">${esc(m.municipi)}</span>
            <span class="pro-sub">${esc(m.comarca)}</span>
          </td>
          <td>
            <span class="pro-count">${esc(m.escoles)}</span>
            <span class="pro-sub">${esc(centreTags.join(" · "))}</span>
          </td>
          <td><strong>${esc(m.escola_mes_propera)}</strong></td>
          <td>
            <span class="pro-route">${esc(m.time)} min</span>
            <span class="pro-sub">${esc(m.distance)} km · ${m.real_route ? "real ORS" : "aprox."}</span>
            ${renderRouteCheck(m)}
          </td>
          <td>
            <button type="button" class="muni-toggle" data-closed-text="${esc(btnText)}" onclick="toggleMunicipalityDetails(this)">${esc(btnText)}</button>
          </td>
        </tr>`;

        html += renderMunicipalitySubRows(m);
      });

      html += `</tbody></table>`;
    }

    container.innerHTML = html;
  };
})();



/* v5.11 · vista municipis coherent: subfiles amb la mateixa disposició */
(function () {
  function esc(v) {
    if (typeof escapeHtml === "function") return escapeHtml(v);
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function routeBlock(item, strongClass = "pro-route") {
    return `
      <span class="${strongClass}">${esc(item.time)} min</span>
      <span class="pro-sub">${esc(item.distance)} km · ${item.real_route ? "real ORS" : "aprox."}</span>
      ${typeof renderRouteCheck === "function" ? renderRouteCheck(item) : ""}
    `;
  }

  function centreSubRow(s, idx, parentMunicipi) {
    const tags = [
      s.rural ? "Rural/ZER" : "Ordinària",
      s.zer ? "ZER" : "",
      s.maxima_complexitat ? "Màx. complexitat" : "",
      s.infantilPrimariaConfirmed ? "Inf+Prim" : ""
    ].filter(Boolean).join(" · ");

    const zerLine = s.zer && s.zer_municipis && s.zer_municipis.length
      ? `<span class="pro-sub">Municipis de la ZER: ${esc(s.zer_municipis.join(", "))}</span>`
      : "";

    return `<tr class="muni-subline">
      <td class="pro-center"><span class="muni-subnum">${idx + 1}</span></td>
      <td class="pro-main-cell">
        <span class="pro-municipality centre-name">${esc(s.nom)}</span>
        <span class="pro-sub">${esc(tags)}</span>
        ${zerLine}
      </td>
      <td>
        <span class="pro-count">1</span>
        <span class="pro-sub">${s.infantilPrimariaConfirmed ? "Inf+Prim" : ""}</span>
      </td>
      <td><strong>${esc(s.nom)}</strong></td>
      <td>${routeBlock(s)}</td>
      <td class="maps-col">${typeof mapsButton === "function" ? mapsButton(s) : ""}</td>
      <td><span class="pro-sub">Centre de ${esc(parentMunicipi || s.municipi || "")}</span></td>
    </tr>`;
  }

  function renderMunicipalityMode(rows) {
    const container = document.getElementById("mainTable");
    if (!container) return;

    if (!rows.length) {
      container.className = "table-wrap empty";
      container.innerHTML = schools.length ? "No hi ha resultats amb aquests filtres." : "El CSV s'ha llegit, però encara no s'ha detectat cap escola. Mira el diagnòstic de dades.";
      return;
    }

    container.className = "table-wrap";
    let html = `<table class="pro-table v58-muni-table"><thead><tr>
      <th>Ordre</th>
      <th>Municipi / centre</th>
      <th>Centres</th>
      <th>Centre més proper</th>
      <th>Millor trajecte</th>
      <th>Google Maps</th>
      <th>Detall</th>
    </tr></thead><tbody>`;

    rows.forEach((m, idx) => {
      const centreTags = [
        `${m.confirmed_count} Inf+Prim`,
        m.zer_count ? `${m.zer_count} amb ZER` : "",
        m.rural_count && !m.zer_count ? `${m.rural_count} rural/ZER` : "",
        m.max_count ? `${m.max_count} màx. complexitat` : ""
      ].filter(Boolean);

      const btnText = `Veure centres (${m.escoles})`;

      html += `<tr class="muni-main-row" data-muni-index="${idx}">
        <td class="pro-center">${idx + 1}</td>
        <td class="pro-main-cell">
          <span class="pro-municipality">${esc(m.municipi)}</span>
          <span class="pro-sub">${esc(m.comarca)}</span>
        </td>
        <td>
          <span class="pro-count">${esc(m.escoles)}</span>
          <span class="pro-sub">${esc(centreTags.join(" · "))}</span>
        </td>
        <td><strong>${esc(m.escola_mes_propera)}</strong></td>
        <td>${routeBlock(m)}</td>
        <td class="maps-col">${typeof mapsButton === "function" ? mapsButton(m) : ""}</td>
        <td>
          <button type="button" class="muni-toggle v58-toggle" data-target="muni-${idx}" data-closed-text="${esc(btnText)}">${esc(btnText)}</button>
        </td>
      </tr>`;

      const subRows = (m.escoles_detall || []).map((s, sidx) => centreSubRow(s, sidx, m.municipi)).join("");
      html += `<tr class="muni-subrow-v58 muni-subrow-v59" data-group="muni-${idx}" style="display:none;">
        <td colspan="7" class="subrow-shell">
          <div class="municipality-open-label">
            <span>Centres dins del municipi</span>
            <strong>${esc(m.municipi)}</strong>
          </div>
          <table class="subtable-same-layout"><tbody>${subRows}</tbody></table>
        </td>
      </tr>`;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
  }

  const previousRenderMainTable = window.renderMainTable;
  window.renderMainTable = function (rows, mode) {
    if (mode === "municipalities") {
      renderMunicipalityMode(rows);
      return;
    }
    return previousRenderMainTable.apply(this, arguments);
  };

  document.addEventListener("click", function (e) {
    const btn = e.target && e.target.closest ? e.target.closest(".v58-toggle") : null;
    if (!btn) return;

    const group = btn.dataset.target;
    const row = document.querySelector(`.muni-subrow-v58[data-group="${group}"]`);
    const mainRow = btn.closest("tr");
    if (!row) return;

    const isOpen = row.style.display !== "none";
    row.style.display = isOpen ? "none" : "table-row";
    if (mainRow) mainRow.classList.toggle("is-open", !isOpen);
    btn.textContent = isOpen ? btn.dataset.closedText : "Amaga centres";
  });
})();



/* v5.11 · vista escoles coherent amb botó Google Maps separat */
(function () {
  function esc(v) {
    if (typeof escapeHtml === "function") return escapeHtml(v);
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function schoolRouteBlock(s) {
    return `
      <span class="route-number">${esc(s.time)} min</span>
      <span class="route-source ${s.real_route ? "real" : "approx"}">${s.real_route ? "real ORS" : "aprox."}</span>
      ${typeof renderRouteCheck === "function" ? renderRouteCheck(s) : ""}
    `;
  }

  function schoolDistanceBlock(s) {
    return `
      <span class="route-number">${esc(s.distance)} km</span>
      <span class="route-source ${s.real_route ? "real" : "approx"}">${s.real_route ? "real ORS" : "aprox."}</span>
    `;
  }

  function renderSchoolsModeV510(rows) {
    const container = document.getElementById("mainTable");
    if (!container) return;

    if (!rows.length) {
      container.className = "table-wrap empty";
      container.innerHTML = schools.length ? "No hi ha resultats amb aquests filtres." : "El CSV s'ha llegit, però encara no s'ha detectat cap escola. Mira el diagnòstic de dades.";
      return;
    }

    container.className = "table-wrap";
    let html = `<table class="pro-table schools-table-v510"><thead><tr>
      <th>Ordre</th>
      <th>Codi</th>
      <th>Escola</th>
      <th>Municipi</th>
      <th>Comarca</th>
      <th>Estudis</th>
      <th>Distància</th>
      <th>Temps</th>
      <th>Google Maps</th>
      <th>Tipus</th>
      <th>Validació</th>
    </tr></thead><tbody>`;

    rows.forEach((s, idx) => {
      let zerInfo = "";
      if (s.zer) {
        const zerName = s.nom_zer && s.nom_zer !== "ZER detectada al directori" ? s.nom_zer : "ZER detectada";
        const municipis = s.zer_municipis && s.zer_municipis.length ? s.zer_municipis.join(", ") : "municipis pendents d'afegir amb la taula de ZER";
        zerInfo = `<div class="zer-info"><strong>${esc(zerName)}</strong><br>Municipis de la ZER: ${esc(municipis)}</div>`;
      }

      const types = [
        s.rural ? badge("Rural/ZER detectada","yes") : badge("Ordinària","no"),
        s.zer ? badge(s.nom_zer || "ZER","yes") : "",
        s.maxima_complexitat ? badge("Màxima complexitat","warn") : "",
        zerInfo
      ].join(" ");

      const valid = [
        s.publicConfirmed ? badge("Pública confirmada","yes") : badge("Pública no confirmada","warn"),
        s.infantilPrimariaConfirmed ? badge("Infantil+Primària confirmat","yes") : badge("Inf/Prim no confirmat","warn")
      ].join(" ");

      html += `<tr class="school-main-row">
        <td class="pro-center">${idx + 1}</td>
        <td><span class="school-code">${esc(s.id || s.codi || "")}</span></td>
        <td class="pro-main-cell">
          <span class="pro-municipality school-name">${esc(s.nom)}</span>
          <span class="pro-sub">${esc(s.adreca || "")}</span>
        </td>
        <td>${esc(s.municipi)}</td>
        <td>${esc(s.comarca)}</td>
        <td><span class="school-studies">${esc(s.estudis)}</span></td>
        <td>${schoolDistanceBlock(s)}</td>
        <td>${schoolRouteBlock(s)}</td>
        <td class="maps-col">${typeof mapsButton === "function" ? mapsButton(s) : ""}</td>
        <td>${types}</td>
        <td>${valid}</td>
      </tr>`;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
  }

  const previousRenderMainTableForSchools = window.renderMainTable;
  window.renderMainTable = function (rows, mode) {
    if (mode === "schools") {
      renderSchoolsModeV510(rows);
      return;
    }
    return previousRenderMainTableForSchools.apply(this, arguments);
  };
})();
