// =========================================================
// script.js — Visualizador de tesis e investigaciones
// Departamento de Geografía . Facultad de Ciencias . UdelaR
// =========================================================

// Límites aproximados de Uruguay, para que el mapa no se aleje del país
const URUGUAY_BOUNDS = L.latLngBounds(
    [-35.3, -58.6],
    [-30.0, -52.9]
);

const map = L.map('map', {
    zoomControl: false,
    maxBounds: URUGUAY_BOUNDS.pad(0.15),
    maxBoundsViscosity: 0.6,
    minZoom: 7
}).setView([-32.85, -56.0], 7);

// Pane dedicado para las etiquetas de departamento: siempre por encima de los puntos
map.createPane('etiquetasPane');
map.getPane('etiquetasPane').style.zIndex = 650;
map.getPane('etiquetasPane').style.pointerEvents = 'none';

function ocultarLoader() {
    const loader = document.getElementById('loader');
    if (loader && !loader.classList.contains('hidden')) {
        loader.classList.add('hidden');
        setTimeout(() => loader.remove(), 500);
    }
}
map.whenReady(ocultarLoader);
window.addEventListener('load', ocultarLoader);
setTimeout(ocultarLoader, 4000);

// Capa base: Carto Light (siempre visible en todo el mapa)
L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
    subdomains: 'abcd', maxZoom: 20,
    attribution: '&copy; CARTO | &copy; OpenStreetMap contributors'
}).addTo(map);
L.control.zoom({ position: 'bottomright' }).addTo(map);

// Rutas a los archivos de datos
let url_geojson_file = 'tesis_4326.geojson';
let url_investigaciones_file = 'investigaciones_4326.geojson';
let url_deptos_file = 'deptos.geojson';

const COLOR_TESIS = '#1d6fa4';
const COLOR_INVESTIGACIONES = '#3f8f4f';
const COLOR_DEPTO_LINEA = '#1a1916';
const COLOR_DEPTO_HOVER = '#d4a017';

let deptosLayer = null;
let deptosDataGlobal = null;
let tesisLayer = null;
let investigacionesLayer = null;
let marcadoresTesis = [];
let marcadoresInvestigaciones = [];
let deptoSeleccionadoLayer = null;
let metricaActual = 'tesis';
let tesisHeatLayer = null;
let investigacionesHeatLayer = null;
let modoTesis = 'puntos';
let modoInvestigaciones = 'puntos';

async function fetchGeoJSON(url) {
    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP error. Status: ${response.status}`);
        return await response.json();
    } catch (err) {
        console.error("No se pudo obtener el GeoJSON.", err);
        return null;
    }
}

function nombreDepartamento(props) {
    if (!props) return 'Sin dato';
    return props.NOMBRE || props.nombre || props.Nombre ||
        props.NAME || props.name || props.DEPARTAMEN || props.depto ||
        'Sin dato';
}

// Ray casting simple, sin librerías externas
function puntoEnAnillo(lat, lng, anillo) {
    let dentro = false;
    for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
        const xi = anillo[i][0], yi = anillo[i][1];
        const xj = anillo[j][0], yj = anillo[j][1];
        const interseca = ((yi > lat) !== (yj > lat)) &&
            (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi);
        if (interseca) dentro = !dentro;
    }
    return dentro;
}
function puntoEnGeometria(lat, lng, geometry) {
    if (!geometry) return false;
    if (geometry.type === 'Polygon') return puntoEnAnillo(lat, lng, geometry.coordinates[0]);
    if (geometry.type === 'MultiPolygon') return geometry.coordinates.some(poly => puntoEnAnillo(lat, lng, poly[0]));
    return false;
}

// ── CAPA DE DEPARTAMENTOS (coropleta, sin etiquetas permanentes) ──────
fetchGeoJSON(url_deptos_file).then(data => {
    if (!data) return;
    deptosDataGlobal = data;

    deptosLayer = L.geoJSON(data, {
        style: function () {
            return { fillColor: COLOR_TESIS, fillOpacity: 0.05, weight: 1.3, color: COLOR_DEPTO_LINEA, opacity: 0.8 };
        },
        onEachFeature: function (feature, layer) {
            layer.on('mouseover', function () {
                if (layer !== deptoSeleccionadoLayer) layer.setStyle({ weight: 2.2, color: COLOR_DEPTO_HOVER });
            });
            layer.on('mouseout', function () {
                if (layer !== deptoSeleccionadoLayer) layer.setStyle({ weight: 1.3, color: COLOR_DEPTO_LINEA });
            });
        }
    }).addTo(map);

    map.fitBounds(deptosLayer.getBounds(), { padding: [20, 20] });
    poblarFiltroDepartamentos(data);
    intentarInicializarAnalisis();
});

function crearMarcadorCirculo(color) {
    return L.divIcon({
        className: 'custom-marker',
        iconSize: [16, 16],
        iconAnchor: [8, 8],
        popupAnchor: [0, -10],
        html: `<span style="display:block;width:14px;height:14px;border-radius:50%;background:${color};border:2px solid #ffffff;"></span>`
    });
}

function filaFicha(etiqueta, valor) {
    return `<div class="popup-ficha-row"><span class="lbl">${etiqueta}</span><span class="val">${valor || '.'}</span></div>`;
}

// Gradiente propio para cada capa de calor, en tonos del mismo color que sus puntos.
// Empieza a colorear antes (desde 0.08) para que un solo punto aislado ya se note,
// y llega a un tono bien oscuro en las zonas de mayor concentración.
function gradienteDesdeColor(hex) {
    if (hex === COLOR_TESIS) {
        return { 0.08: 'rgba(29,111,164,0.55)', 0.35: '#4a91c4', 0.65: COLOR_TESIS, 1.0: '#0a3350' };
    }
    return { 0.08: 'rgba(63,143,79,0.55)', 0.35: '#5fae70', 0.65: COLOR_INVESTIGACIONES, 1.0: '#173f1e' };
}

function construirHeatLayer(marcadores, colorHex) {
    const puntos = marcadores.map(m => [m.latlng.lat, m.latlng.lng, 1]);
    return L.heatLayer(puntos, {
        radius: 30,
        blur: 12,
        maxZoom: 11,
        max: 2.2,
        minOpacity: 0.5,
        gradient: gradienteDesdeColor(colorHex)
    });
}

// Muestra puntos, mapa de calor, o nada, según el modo elegido para cada capa
// ('oculto' | 'puntos' | 'calor')
function sincronizarCapaTesis() {
    if (tesisLayer && map.hasLayer(tesisLayer)) map.removeLayer(tesisLayer);
    if (tesisHeatLayer && map.hasLayer(tesisHeatLayer)) map.removeLayer(tesisHeatLayer);
    if (modoTesis === 'calor') {
        if (tesisHeatLayer) map.addLayer(tesisHeatLayer);
    } else if (modoTesis === 'puntos' && tesisLayer) {
        map.addLayer(tesisLayer);
    }
}
function sincronizarCapaInvestigaciones() {
    if (investigacionesLayer && map.hasLayer(investigacionesLayer)) map.removeLayer(investigacionesLayer);
    if (investigacionesHeatLayer && map.hasLayer(investigacionesHeatLayer)) map.removeLayer(investigacionesHeatLayer);
    if (modoInvestigaciones === 'calor') {
        if (investigacionesHeatLayer) map.addLayer(investigacionesHeatLayer);
    } else if (modoInvestigaciones === 'puntos' && investigacionesLayer) {
        map.addLayer(investigacionesLayer);
    }
}

// ── CAPA DE INVESTIGACIONES ─────────────────────────────────
fetchGeoJSON(url_investigaciones_file).then(data => {
    if (!data) return;

    investigacionesLayer = L.geoJSON(data, {
        pointToLayer: function (feature, latlng) {
            const marker = L.marker(latlng, { icon: crearMarcadorCirculo(COLOR_INVESTIGACIONES) });
            marcadoresInvestigaciones.push({ marker, latlng, feature });
            return marker;
        },
        onEachFeature: function (feature, layer) {
            const p = feature.properties || {};
            const popupcontent = `
                <div class="popup-ficha">
                    <div class="popup-ficha-top tipo-investigacion">
                        <div class="popup-ficha-badge">Investigación</div>
                        <div class="popup-ficha-titulo">${p.titulo || 'Sin título'}</div>
                    </div>
                    <div class="popup-ficha-body">
                        ${filaFicha('Código', p.codigo)}
                        ${filaFicha('Autor/a', p.responsabl)}
                        ${filaFicha('Financiación', p.financia)}
                        ${filaFicha('Año', p.publicacio)}
                    </div>
                </div>
            `;
            layer.bindPopup(popupcontent, { className: 'ficha-popup' });
        }
    });

    investigacionesHeatLayer = construirHeatLayer(marcadoresInvestigaciones, COLOR_INVESTIGACIONES);
    sincronizarCapaInvestigaciones();

    actualizarEstado();
    intentarInicializarAnalisis();
});

// ── CAPA DE TESIS DE GRADO ───────────────────────────────────
fetchGeoJSON(url_geojson_file).then(data => {
    if (!data) return;

    tesisLayer = L.geoJSON(data, {
        pointToLayer: function (feature, latlng) {
            const marker = L.marker(latlng, { icon: crearMarcadorCirculo(COLOR_TESIS) });
            marcadoresTesis.push({ marker, latlng, feature });
            return marker;
        },
        onEachFeature: function (feature, layer) {
            const p = feature.properties || {};
            const verLink = p.link ? `<a href="${p.link}" target="_blank" class="popup-ver-link">Ir al recurso</a>` : '';
            const popupcontent = `
                <div class="popup-ficha">
                    <div class="popup-ficha-top tipo-tesis">
                        <div class="popup-ficha-badge">Tesis de grado</div>
                        <div class="popup-ficha-titulo">${p.titulo || 'Sin título'}</div>
                    </div>
                    <div class="popup-ficha-body">
                        ${filaFicha('Código', p.codigo)}
                        ${filaFicha('Autor/a', p.autor)}
                        ${filaFicha('Año', p.publicacio)}
                        ${filaFicha('Tipo', p.tipo)}
                        ${verLink}
                    </div>
                </div>
            `;
            layer.bindPopup(popupcontent, { className: 'ficha-popup' });
        }
    });

    tesisHeatLayer = construirHeatLayer(marcadoresTesis, COLOR_TESIS);
    sincronizarCapaTesis();

    actualizarEstado();
    intentarInicializarAnalisis();
});

let miniMap = new L.Control.MiniMap(
    new L.TileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { minZoom: 0, maxZoom: 7, attribution: 'Map data &copy; OpenStreetMap contributors' }),
    { toggleDisplay: true }
).addTo(map);

// ── PANEL DE CAPAS Y FILTROS ────────────────────────────────
const panel = L.control({ position: 'topright' });
panel.onAdd = function () {
    const div = L.DomUtil.create('div', 'map-controls');
    L.DomEvent.disableClickPropagation(div);
    L.DomEvent.disableScrollPropagation(div);
    div.innerHTML = `
        <div>
            <div class="ctrl-title">Capas</div>
            <label class="layer-row" style="margin-bottom:6px">
                <input type="checkbox" id="toggle-deptos" checked>
                <span class="toggle-track"></span>
                <span class="dot-label"><span class="ctrl-dot-square"></span>Departamentos</span>
            </label>
            <div class="capa-titulo"><span class="ctrl-dot" style="background:${COLOR_TESIS}"></span>Tesis de grado</div>
            <div class="segmented" data-tipo="tesis">
                <button type="button" class="seg-btn active" data-modo="puntos">Puntos</button>
                <button type="button" class="seg-btn seg-btn-small" data-modo="calor">Mapa de calor</button>
                <button type="button" class="seg-btn" data-modo="oculto">Oculto</button>
            </div>
            <div class="capa-titulo" style="margin-top:10px"><span class="ctrl-dot" style="background:${COLOR_INVESTIGACIONES}"></span>Investigaciones</div>
            <div class="segmented" data-tipo="investigaciones">
                <button type="button" class="seg-btn active" data-modo="puntos">Puntos</button>
                <button type="button" class="seg-btn seg-btn-small" data-modo="calor">Mapa de calor</button>
                <button type="button" class="seg-btn" data-modo="oculto">Oculto</button>
            </div>
        </div>
        <div>
            <div class="ctrl-title">Variable de la coropleta</div>
            <select id="selector-metrica" class="ctrl-select">
                <option value="tesis">Cantidad de tesis</option>
                <option value="investigaciones">Cantidad de investigaciones</option>
            </select>
            <label class="layer-row" style="margin-top:8px">
                <input type="checkbox" id="toggle-etiquetas" checked>
                <span class="toggle-track"></span>
                <span class="dot-label"><span class="ctrl-dot-square"></span>Mostrar etiquetas</span>
            </label>
        </div>
        <div>
            <div class="ctrl-title">Ir a un departamento</div>
            <select id="filtro-depto" class="ctrl-select">
                <option value="todos">Todos los departamentos</option>
            </select>
        </div>
        <div id="status-map" class="status-map"></div>
    `;
    return div;
};
panel.addTo(map);

document.getElementById('toggle-deptos').addEventListener('change', function (e) {
    if (!deptosLayer) return;
    if (e.target.checked) map.addLayer(deptosLayer); else map.removeLayer(deptosLayer);
});

// Control de 3 estados (Oculto / Puntos / Calor) para tesis e investigaciones
document.querySelectorAll('.segmented').forEach(grupo => {
    const tipo = grupo.getAttribute('data-tipo');
    grupo.querySelectorAll('.seg-btn').forEach(boton => {
        boton.addEventListener('click', function () {
            grupo.querySelectorAll('.seg-btn').forEach(b => b.classList.remove('active'));
            boton.classList.add('active');
            const modo = boton.getAttribute('data-modo');
            if (tipo === 'tesis') {
                modoTesis = modo;
                sincronizarCapaTesis();
            } else {
                modoInvestigaciones = modo;
                sincronizarCapaInvestigaciones();
            }
            actualizarLeyenda();
            actualizarEstado();
        });
    });
});

document.getElementById('selector-metrica').addEventListener('change', function (e) {
    metricaActual = e.target.value;
    pintarCoropleta();
});
document.getElementById('toggle-etiquetas').addEventListener('change', function (e) {
    if (e.target.checked) map.addLayer(etiquetasDeptos); else map.removeLayer(etiquetasDeptos);
});

function poblarFiltroDepartamentos(data) {
    const select = document.getElementById('filtro-depto');
    if (!select) return;
    const nombres = data.features.map(f => nombreDepartamento(f.properties)).sort((a, b) => a.localeCompare(b, 'es'));
    nombres.forEach(nombre => {
        const opt = document.createElement('option');
        opt.value = nombre;
        opt.textContent = nombre;
        select.appendChild(opt);
    });
    select.addEventListener('change', function () {
        filtrarPorDepartamento(select.value, data);
    });
}

function filtrarPorDepartamento(nombreElegido, deptosData) {
    if (deptoSeleccionadoLayer) {
        deptoSeleccionadoLayer.setStyle({ weight: 1.3, color: COLOR_DEPTO_LINEA });
        deptoSeleccionadoLayer = null;
        pintarCoropleta();
    }

    if (nombreElegido === 'todos') {
        [...marcadoresTesis, ...marcadoresInvestigaciones].forEach(m => m.marker.setOpacity(1));
        if (deptosLayer) map.fitBounds(deptosLayer.getBounds(), { padding: [20, 20] });
        actualizarEstado();
        return;
    }

    const featureDepto = deptosData.features.find(f => nombreDepartamento(f.properties) === nombreElegido);
    if (!featureDepto) return;

    if (deptosLayer) {
        deptosLayer.eachLayer(layer => {
            if (nombreDepartamento(layer.feature.properties) === nombreElegido) {
                layer.setStyle({ weight: 2.4, color: COLOR_DEPTO_HOVER, fillOpacity: 0.22 });
                deptoSeleccionadoLayer = layer;
                map.fitBounds(layer.getBounds(), { padding: [30, 30] });
            }
        });
    }

    [...marcadoresTesis, ...marcadoresInvestigaciones].forEach(m => {
        const dentro = puntoEnGeometria(m.latlng.lat, m.latlng.lng, featureDepto.geometry);
        m.marker.setOpacity(dentro ? 1 : 0.08);
    });

    actualizarEstado(nombreElegido);
}

function actualizarEstado(nombreDepto) {
    const status = document.getElementById('status-map');
    if (!status) return;
    const zona = nombreDepto && nombreDepto !== 'todos' ? ` en ${nombreDepto}` : '';
    status.innerHTML = `${marcadoresTesis.length} tesis${zona} . ${marcadoresInvestigaciones.length} investigaciones${zona}`;
}

// ── ANÁLISIS POR DEPARTAMENTO (coropleta + datos para el dashboard) ───
let analisisListo = false;
let conteosPorDepto = [];
let etiquetasDeptos = L.layerGroup().addTo(map);

function intentarInicializarAnalisis() {
    if (analisisListo || !deptosDataGlobal || !tesisLayer || !investigacionesLayer) return;
    analisisListo = true;

    conteosPorDepto = deptosDataGlobal.features.map(f => {
        const nombre = nombreDepartamento(f.properties);
        const tesis = marcadoresTesis.filter(m => puntoEnGeometria(m.latlng.lat, m.latlng.lng, f.geometry)).length;
        const investigaciones = marcadoresInvestigaciones.filter(m => puntoEnGeometria(m.latlng.lat, m.latlng.lng, f.geometry)).length;
        return { nombre, tesis, investigaciones, feature: f };
    });

    pintarCoropleta();
    renderDashboard();
}

// Punto de referencia para la etiqueta: el promedio de los vértices del
// anillo más ancho de la geometría. Funciona mejor que el centro del
// rectángulo delimitador en polígonos alargados o con forma irregular.
function centroDeEtiqueta(geometry) {
    const rings = geometry.type === 'Polygon' ? [geometry.coordinates[0]] : geometry.coordinates.map(p => p[0]);
    const mejorAnillo = rings.reduce((a, b) => {
        const anchoB = Math.max(...b.map(c => c[0])) - Math.min(...b.map(c => c[0]));
        const anchoA = Math.max(...a.map(c => c[0])) - Math.min(...a.map(c => c[0]));
        return anchoB > anchoA ? b : a;
    });
    const cx = mejorAnillo.reduce((s, c) => s + c[0], 0) / mejorAnillo.length;
    const cy = mejorAnillo.reduce((s, c) => s + c[1], 0) / mejorAnillo.length;
    return L.latLng(cy, cx);
}

// Todos los puntos (tesis e investigaciones) que caen dentro de un departamento
function puntosEnDepto(feature) {
    return [...marcadoresTesis, ...marcadoresInvestigaciones]
        .filter(m => puntoEnGeometria(m.latlng.lat, m.latlng.lng, feature.geometry))
        .map(m => m.latlng);
}

// Recorre una grilla dentro del departamento y elige el punto más alejado
// de los marcadores existentes, sin despegarse demasiado del centro real.
function mejorPosicionEtiqueta(feature, bounds, centro, puntos) {
    if (puntos.length === 0) return centro;

    const pasos = 8;
    const margen = Math.min(bounds.getNorth() - bounds.getSouth(), bounds.getEast() - bounds.getWest()) * 0.06;
    let mejor = centro;
    let mejorPuntaje = -Infinity;

    for (let i = 0; i <= pasos; i++) {
        for (let j = 0; j <= pasos; j++) {
            const lat = bounds.getSouth() + (bounds.getNorth() - bounds.getSouth()) * (i / pasos);
            const lng = bounds.getWest() + (bounds.getEast() - bounds.getWest()) * (j / pasos);
            if (!puntoEnGeometria(lat, lng, feature.geometry)) continue;

            // Exige un margen respecto al límite del departamento, para que la
            // etiqueta no quede pegada al borde ni asome hacia afuera.
            const conMargen =
                puntoEnGeometria(lat + margen, lng, feature.geometry) &&
                puntoEnGeometria(lat - margen, lng, feature.geometry) &&
                puntoEnGeometria(lat, lng + margen, feature.geometry) &&
                puntoEnGeometria(lat, lng - margen, feature.geometry);
            if (!conMargen) continue;

            const distMinPuntos = Math.min(...puntos.map(p => Math.hypot(p.lat - lat, p.lng - lng)));
            const distCentro = Math.hypot(centro.lat - lat, centro.lng - lng);
            // Prioriza alejarse de los puntos, pero penaliza irse muy lejos del centro real
            const puntaje = distMinPuntos - distCentro * 0.5;

            if (puntaje > mejorPuntaje) {
                mejorPuntaje = puntaje;
                mejor = L.latLng(lat, lng);
            }
        }
    }
    return mejor;
}

function pintarCoropleta() {
    if (!deptosLayer || conteosPorDepto.length === 0) return;
    const color = metricaActual === 'tesis' ? COLOR_TESIS : COLOR_INVESTIGACIONES;
    const unidad = metricaActual === 'tesis' ? 'tesis' : 'inv.';
    const totalGeneral = conteosPorDepto.reduce((acc, d) => acc + d[metricaActual], 0) || 1;
    const maxValor = Math.max(...conteosPorDepto.map(d => d[metricaActual]), 1);

    etiquetasDeptos.clearLayers();

    deptosLayer.eachLayer(layer => {
        const nombre = nombreDepartamento(layer.feature.properties);
        const info = conteosPorDepto.find(d => d.nombre === nombre);
        if (!info) return;
        const valor = info[metricaActual];
        const pct = ((valor / totalGeneral) * 100).toFixed(1);
        const intensidad = 0.05 + (valor / maxValor) * 0.55;

        if (layer !== deptoSeleccionadoLayer) {
            layer.setStyle({ fillColor: color, fillOpacity: intensidad });
        } else {
            layer.setStyle({ fillColor: color });
        }

        const etiquetaMetrica = metricaActual === 'tesis' ? 'tesis' : 'investigaciones';
        layer.unbindTooltip();
        layer.bindTooltip(`<b>${nombre}</b><br>${valor} ${etiquetaMetrica} (${pct}%)`, { sticky: true, className: 'depto-tooltip' });

        // Sin etiqueta permanente cuando no hay datos, para no llenar el
        // mapa de "0 tesis" y despejar los departamentos que sí tienen algo.
        if (valor === 0) return;

        const centro = centroDeEtiqueta(layer.feature.geometry);
        const esMontevideo = nombre.toUpperCase().includes('MONTEVIDEO');
        const posEtiqueta = esMontevideo
            ? L.latLng(centro.lat - 0.55, centro.lng + 0.05)
            : mejorPosicionEtiqueta(layer.feature, layer.getBounds(), centro, puntosEnDepto(layer.feature));

        if (esMontevideo) {
            L.polyline([centro, posEtiqueta], { color: '#6b6860', weight: 1, dashArray: '2,3', interactive: false, pane: 'etiquetasPane' }).addTo(etiquetasDeptos);
        }

        L.marker(posEtiqueta, {
            pane: 'etiquetasPane',
            icon: L.divIcon({
                className: `depto-count-label color-${metricaActual}`,
                html: `<div class="depto-count-inner">${valor} ${unidad}<br><span class="depto-count-pct">${pct}%</span></div>`,
                iconSize: null,
                iconAnchor: null
            }),
            interactive: false
        }).addTo(etiquetasDeptos);
    });
}

// ── LEYENDA ──────────────────────────────────────────────────
// Se redibuja cada vez que cambia el modo (puntos/calor) de alguna capa,
// para que siempre quede claro qué está mostrando el mapa.
let leyendaDiv = null;

function filaLeyenda(colorHex, etiqueta, modo) {
    if (modo === 'oculto') return '';
    if (modo === 'calor') {
        const grad = gradienteDesdeColor(colorHex);
        const barra = `linear-gradient(90deg, ${grad[0.08]}, ${grad[0.35]}, ${grad[0.65]}, ${grad[1.0]})`;
        return `
            <div class="legend-row legend-row-calor">
                <span class="legend-heat-bar" style="background:${barra}"></span> ${etiqueta} (calor)
            </div>
            <div class="legend-note legend-note-calor">La intensidad cromática es proporcional a la densidad de registros por área</div>
        `;
    }
    return `<div class="legend-row"><span class="legend-dot" style="background:${colorHex}"></span> ${etiqueta}</div>`;
}

function actualizarLeyenda() {
    if (!leyendaDiv) return;
    leyendaDiv.innerHTML = `
        <div class="legend-title">Referencias</div>
        ${filaLeyenda(COLOR_TESIS, 'Tesis de grado', modoTesis)}
        ${filaLeyenda(COLOR_INVESTIGACIONES, 'Investigaciones', modoInvestigaciones)}
    `;
}

const leyenda = L.control({ position: 'bottomleft' });
leyenda.onAdd = function () {
    leyendaDiv = L.DomUtil.create('div', 'map-legend');
    actualizarLeyenda();
    return leyendaDiv;
};
leyenda.addTo(map);

// =========================================================
// DASHBOARD
// =========================================================
let chartDeptos = null;
let chartTipos = null;
let chartAnios = null;

function renderDashboard() {
    if (typeof Chart === 'undefined') return;

    // KPIs
    const totalTesis = marcadoresTesis.length;
    const totalInvest = marcadoresInvestigaciones.length;
    const topTesis = [...conteosPorDepto].sort((a, b) => b.tesis - a.tesis)[0];
    const topInvest = [...conteosPorDepto].sort((a, b) => b.investigaciones - a.investigaciones)[0];

    setTexto('kpi-total-tesis', totalTesis);
    setTexto('kpi-total-investigaciones', totalInvest);
    setTexto('kpi-depto-top-tesis', topTesis ? `${topTesis.nombre} (${topTesis.tesis})` : '.');
    setTexto('kpi-depto-top-investigaciones', topInvest ? `${topInvest.nombre} (${topInvest.investigaciones})` : '.');

    // Gráfico: tesis e investigaciones por departamento
    const nombresOrdenados = [...conteosPorDepto].sort((a, b) => (b.tesis + b.investigaciones) - (a.tesis + a.investigaciones));
    const ctxDeptos = document.getElementById('chart-deptos');
    if (ctxDeptos) {
        if (chartDeptos) chartDeptos.destroy();
        chartDeptos = new Chart(ctxDeptos, {
            type: 'bar',
            data: {
                labels: nombresOrdenados.map(d => d.nombre),
                datasets: [
                    { label: 'Tesis', data: nombresOrdenados.map(d => d.tesis), backgroundColor: COLOR_TESIS },
                    { label: 'Investigaciones', data: nombresOrdenados.map(d => d.investigaciones), backgroundColor: COLOR_INVESTIGACIONES }
                ]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: { x: { stacked: false }, y: { beginAtZero: true, ticks: { precision: 0 } } }
            }
        });
    }

    // Gráfico: tipos de tesis
    const conteoTipos = {};
    marcadoresTesis.forEach(m => {
        const tipo = (m.feature.properties && m.feature.properties.tipo) || 'Sin dato';
        conteoTipos[tipo] = (conteoTipos[tipo] || 0) + 1;
    });
    const ctxTipos = document.getElementById('chart-tipos');
    if (ctxTipos) {
        if (chartTipos) chartTipos.destroy();
        chartTipos = new Chart(ctxTipos, {
            type: 'doughnut',
            data: {
                labels: Object.keys(conteoTipos),
                datasets: [{ data: Object.values(conteoTipos), backgroundColor: ['#1d6fa4', '#3f8f4f', '#d4a017', '#8a5fb0', '#c2452f'] }]
            },
            options: { responsive: true, maintainAspectRatio: false }
        });
    }

    // Gráfico: publicaciones por año (tesis + investigaciones)
    // Cuando el dato es un rango (por ejemplo "2013-2015"), se agrupa en el
    // último año de ese rango. El año 2099 se descarta por no ser un dato real.
    const conteoAnios = {};
    [...marcadoresTesis, ...marcadoresInvestigaciones].forEach(m => {
        const raw = m.feature.properties && m.feature.properties.publicacio;
        const anio = normalizarAnio(raw);
        if (!anio || anio === '2099') return;
        conteoAnios[anio] = (conteoAnios[anio] || 0) + 1;
    });
    const aniosOrdenados = Object.keys(conteoAnios).sort();
    const ctxAnios = document.getElementById('chart-anios');
    if (ctxAnios) {
        if (chartAnios) chartAnios.destroy();
        chartAnios = new Chart(ctxAnios, {
            type: 'line',
            data: {
                labels: aniosOrdenados,
                datasets: [{ label: 'Publicaciones por año', data: aniosOrdenados.map(a => conteoAnios[a]), borderColor: COLOR_TESIS, backgroundColor: 'rgba(29,111,164,.15)', fill: true, tension: .25 }]
            },
            options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
        });
    }
}

// Si el valor es un rango como "2013-2015" o "2020-2024", se queda solo
// con el último año. Si es un año simple, lo devuelve tal cual.
function normalizarAnio(valor) {
    if (!valor) return null;
    const partes = String(valor).trim().split('-').map(s => s.trim()).filter(Boolean);
    return partes.length ? partes[partes.length - 1] : null;
}

function setTexto(id, valor) {
    const el = document.getElementById(id);
    if (el) el.textContent = valor;
}

// =========================================================
// CAMBIO DE PESTAÑA (Mapa / Dashboard)
// =========================================================
const btnMapa = document.getElementById('btn-vista-mapa');
const btnDash = document.getElementById('btn-vista-dashboard');
const vistaMapa = document.getElementById('view-mapa');
const vistaDash = document.getElementById('view-dashboard');

if (btnMapa && btnDash && vistaMapa && vistaDash) {
    btnMapa.addEventListener('click', function () {
        btnMapa.classList.add('active');
        btnDash.classList.remove('active');
        vistaMapa.classList.remove('hidden');
        vistaDash.classList.add('hidden');
        setTimeout(() => map.invalidateSize(), 50);
    });
    btnDash.addEventListener('click', function () {
        btnDash.classList.add('active');
        btnMapa.classList.remove('active');
        vistaDash.classList.remove('hidden');
        vistaMapa.classList.add('hidden');
        // Los gráficos se crean mientras esta pestaña está oculta, así que
        // Chart.js mide mal el contenedor. Al mostrar la pestaña, hay que
        // avisarle a cada gráfico que se reajuste al tamaño real.
        setTimeout(() => {
            [chartDeptos, chartTipos, chartAnios].forEach(c => { if (c) c.resize(); });
        }, 50);
    });
}
