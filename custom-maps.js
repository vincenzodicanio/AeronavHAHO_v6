/* AeronavHAHO - Mappe personalizzate da file XML (formato Mobile Atlas Creator)
 * Condiviso tra Navigatore (nav.html) e Planner (index.html): le mappe importate
 * sono salvate in localStorage (stessa origine) e quindi visibili in entrambi.
 * Richiede Leaflet (L) solo per buildLayer().
 */
(function (global) {
  "use strict";

  var KEY = "aeronav_haho_custommaps_v1";
  var PREFIX = "custom:";
  var MAX_MAPS = 30;
  var MAX_XML_BYTES = 1024 * 1024;
  var MOBAC_TAGS = { custommapsource: 1, customwmsmapsource: 1, custommultilayermapsource: 1 };

  // ---------- Archivio ----------
  function load() {
    try {
      var raw = JSON.parse(localStorage.getItem(KEY));
      if (Array.isArray(raw)) {
        return raw.filter(function (m) {
          return m && typeof m.id === "string" && typeof m.name === "string" && Array.isArray(m.layers) && m.layers.length;
        });
      }
    } catch (e) { /* archivio vuoto o corrotto */ }
    return [];
  }

  function save(list) {
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
      return true;
    } catch (e) {
      return false;
    }
  }

  function find(list, type) {
    if (typeof type !== "string" || type.indexOf(PREFIX) !== 0) return null;
    var id = type.slice(PREFIX.length);
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  // ---------- Parsing XML MOBAC ----------
  function xmlText(el, name) {
    var n = name.toLowerCase();
    for (var i = 0; i < el.children.length; i++) {
      var c = el.children[i];
      if (c.localName.toLowerCase() === n) return (c.textContent || "").trim();
    }
    return "";
  }

  function xmlChild(el, name) {
    var n = name.toLowerCase();
    for (var i = 0; i < el.children.length; i++) {
      if (el.children[i].localName.toLowerCase() === n) return el.children[i];
    }
    return null;
  }

  function parseZoomRange(el) {
    var minZ = parseInt(xmlText(el, "minZoom"), 10);
    var maxZ = parseInt(xmlText(el, "maxZoom"), 10);
    if (!isFinite(minZ)) minZ = 0;
    if (!isFinite(maxZ)) maxZ = 18;
    minZ = Math.min(Math.max(minZ, 0), 22);
    maxZ = Math.min(Math.max(maxZ, 0), 22);
    if (maxZ < minZ) { var t = minZ; minZ = maxZ; maxZ = t; }
    return { minZoom: minZ, maxZoom: maxZ };
  }

  function parseLayer(el) {
    var tag = el.localName.toLowerCase();
    var z = parseZoomRange(el);
    var rawUrl = xmlText(el, "url");
    if (!/^https?:\/\//i.test(rawUrl)) throw new Error("URL mancante o non http/https");

    if (tag === "custommapsource") {
      var serverParts = xmlText(el, "serverParts").split(/[\s,;]+/).filter(Boolean);
      var url = rawUrl
        .replace(/\{\$x\}/gi, "{x}")
        .replace(/\{\$y\}/gi, "{y}")
        .replace(/\{\$z\}/gi, "{z}")
        .replace(/\{\$q\}/gi, "{q}")
        .replace(/\{\$serverpart\}/gi, "{s}");
      var unknown = url.match(/\{\$[^}]*\}/);
      if (unknown) throw new Error("segnaposto non supportato " + unknown[0]);
      var hasXyz = url.indexOf("{x}") >= 0 && url.indexOf("{y}") >= 0 && url.indexOf("{z}") >= 0;
      if (!hasXyz && url.indexOf("{q}") < 0) {
        throw new Error("l'URL deve contenere {$x}, {$y} e {$z} (oppure {$q})");
      }
      if (url.indexOf("{s}") >= 0 && !serverParts.length) throw new Error("{$serverpart} senza <serverParts>");
      return {
        kind: "xyz", url: url, serverParts: serverParts,
        invertY: /^true$/i.test(xmlText(el, "invertYCoordinate")),
        minZoom: z.minZoom, maxZoom: z.maxZoom
      };
    }

    // customWmsMapSource
    var layersTxt = xmlText(el, "layers");
    if (!layersTxt) throw new Error("WMS senza <layers>");
    var crs = (xmlText(el, "coordinatesystem") || "EPSG:3857").toUpperCase();
    var tileType = xmlText(el, "tileType").toLowerCase();
    var params = {};
    var extra = xmlText(el, "aditionalparameters") || xmlText(el, "additionalparameters");
    if (extra) {
      new URLSearchParams(extra.replace(/^[?&]+/, "")).forEach(function (v, k) {
        if (k) params[k] = v;
      });
    }
    var ly = {
      kind: "wms", url: rawUrl, layers: layersTxt,
      styles: xmlText(el, "styles"),
      version: xmlText(el, "version") || "1.1.1",
      format: (tileType === "jpg" || tileType === "jpeg") ? "image/jpeg" : "image/png",
      params: params,
      minZoom: z.minZoom, maxZoom: z.maxZoom
    };
    if (crs !== "EPSG:3857" && crs !== "EPSG:900913") ly.note = crs;
    return ly;
  }

  // Ritorna [{ name, layers }]; lancia Error con il motivo se il file non e' valido
  function parseXml(text, fileName) {
    var doc = new DOMParser().parseFromString(text, "application/xml");
    if (!doc.documentElement || doc.getElementsByTagName("parsererror").length) {
      throw new Error("XML non valido");
    }
    var sources = [];
    (function walk(el) {
      if (MOBAC_TAGS[el.localName.toLowerCase()]) { sources.push(el); return; }
      for (var i = 0; i < el.children.length; i++) walk(el.children[i]);
    })(doc.documentElement);
    if (!sources.length) {
      throw new Error("nessuna mappa MOBAC trovata (customMapSource / customMultiLayerMapSource / customWmsMapSource)");
    }

    var baseName = String(fileName || "mappa").replace(/\.xml$/i, "");
    return sources.map(function (el, idx) {
      var name = (xmlText(el, "name") || (sources.length > 1 ? baseName + " " + (idx + 1) : baseName)).slice(0, 60);
      var layers = [];
      if (el.localName.toLowerCase() === "custommultilayermapsource") {
        var box = xmlChild(el, "layers");
        if (!box) throw new Error(name + ": multilayer senza <layers>");
        for (var i = 0; i < box.children.length; i++) {
          var t = box.children[i].localName.toLowerCase();
          if (t === "custommapsource" || t === "customwmsmapsource") layers.push(parseLayer(box.children[i]));
        }
        if (!layers.length) throw new Error(name + ": nessun livello valido");
      } else {
        layers = [parseLayer(el)];
      }
      return { name: name, layers: layers };
    });
  }

  function decodeBuffer(buf) {
    var text = new TextDecoder("utf-8").decode(buf);
    var m = text.slice(0, 200).match(/<\?xml[^>]*encoding=["']([^"']+)["']/i);
    if (m && !/^utf-?8$/i.test(m[1])) {
      try { text = new TextDecoder(m[1]).decode(buf); } catch (e) { /* resta UTF-8 */ }
    }
    return text.replace(/^\uFEFF/, "");
  }

  // Quadkey (Bing / Virtual Earth): {$q} nell'URL
  function quadKey(x, y, z) {
    var q = "";
    for (var i = z; i > 0; i--) {
      var digit = 0, mask = 1 << (i - 1);
      if ((x & mask) !== 0) digit += 1;
      if ((y & mask) !== 0) digit += 2;
      q += digit;
    }
    return q;
  }

  // ---------- Leaflet ----------
  function buildLayer(cm) {
    var parts = cm.layers.map(function (ly, i) {
      var common = {
        minZoom: ly.minZoom,
        maxNativeZoom: ly.maxZoom,
        maxZoom: Math.max(ly.maxZoom, 19),
        zIndex: i + 1
      };
      if (ly.kind === "wms") {
        var opts = Object.assign({}, ly.params || {}, common, {
          layers: ly.layers,
          styles: ly.styles || "",
          version: ly.version || "1.1.1",
          format: ly.format || "image/png",
          transparent: ly.format !== "image/jpeg"
        });
        return L.tileLayer.wms(ly.url, opts);
      }
      return L.tileLayer(ly.url, Object.assign(common, {
        tms: !!ly.invertY,
        q: function (d) { return quadKey(d.x, d.y, d.z); },   // usato solo se l'URL contiene {q}
        subdomains: (ly.serverParts && ly.serverParts.length) ? ly.serverParts : "abc"
      }));
    });
    return parts.length === 1 ? parts[0] : L.layerGroup(parts);
  }

  // ---------- Download area (solo livelli XYZ) ----------
  // Replica esattamente gli URL generati da Leaflet, cosi' la cache dei tasselli li riconosce.
  function xyzTileUrls(cm, z, x, y) {
    var urls = [];
    cm.layers.forEach(function (ly) {
      if (ly.kind !== "xyz" || z < ly.minZoom || z > ly.maxZoom) return;
      var ty = ly.invertY ? (Math.pow(2, z) - 1 - y) : y;
      var s = (ly.serverParts && ly.serverParts.length)
        ? ly.serverParts[Math.abs(x + y) % ly.serverParts.length]
        : ["a", "b", "c"][Math.abs(x + y) % 3];
      urls.push(ly.url
        .replace(/\{s\}/g, s)
        .replace(/\{x\}/g, x)
        .replace(/\{y\}/g, ty)
        .replace(/\{z\}/g, z)
        .replace(/\{q\}/g, quadKey(x, y, z)));
    });
    return urls;
  }

  function xyzLayers(cm) {
    return cm.layers.filter(function (ly) { return ly.kind === "xyz"; });
  }

  global.CustomMaps = {
    KEY: KEY,
    PREFIX: PREFIX,
    MAX_MAPS: MAX_MAPS,
    MAX_XML_BYTES: MAX_XML_BYTES,
    load: load,
    save: save,
    find: find,
    parseXml: parseXml,
    decodeBuffer: decodeBuffer,
    buildLayer: buildLayer,
    xyzTileUrls: xyzTileUrls,
    xyzLayers: xyzLayers
  };
})(window);
