/* Atlased share link page. The list travels in the link after "#", which browsers never send to the
   server. Format: #1.<base64url of raw DEFLATE of the payload JSON>. Everything in it is treated as
   untrusted: it is checked field by field and only ever written as text.

   Apple's rules shape the page. The link carries Apple Place IDs, never Apple's names or coordinates.
   The page asks Apple for each name with MapKit JS and shows the places on an Apple map beside them
   (Apple Developer Program License Agreement, Attachment 6, sections 1.1, 2.4 and 2.5). Names the
   traveller typed are their own and go in the link as they wrote them. Without Apple (no token, no
   answer, offline) the list still works: each Apple place shows its kind and opens in Apple Maps. */
(function (root) {
  "use strict";

  var VERSION = 1;
  var MAX_LINK = 16000;     // characters after "#"; a longer link is refused before it is decoded
  var MAX_OUT = 256 * 1024; // a link never inflates past this

  // The getatlased.com MapKit JS token: a MapKit JS token restricted to the getatlased.com domain,
  // with no expiry. Only the Account Holder or an Admin can make it, in the Apple Developer account
  // under Certificates, Identifiers & Profiles > Services > Maps > Configure Tokens. Paste it between
  // the quotes. It is safe to publish: Apple accepts it only on pages from getatlased.com.
  // Left empty, the page never loads Apple's script: there is no map, and each Apple place shows its
  // kind in gray ("Museum") and still opens in Apple Maps by its Place ID.
  var MAPKIT_TOKEN = "eyJraWQiOiJERFRENzNUR1VaIiwidHlwIjoiSldUIiwiYWxnIjoiRVMyNTYifQ.eyJpc3MiOiJGNDhCTDQ4OFdZIiwiaWF0IjoxNzk2MDgzNjc3LCJvcmlnaW4iOiJnZXRhdGxhc2VkLmNvbSIsInNjb3BlIjoibWFwa2l0X2pzIn0.jzwbjG1jzdsvjdOuLIqcm_EbKhJN2tzz977HT0hGrxqvDMtPUOWRl87kKW2vMbeeEzEhepgHeRf-bJ1H_np2zg";
  var APPLE_WAIT = 12000;   // milliseconds to wait for Apple's script and its answers before going without

  // ---- Decoding -------------------------------------------------------------------------------

  function LinkError(kind) { this.kind = kind; }

  function fromBase64url(text) {
    var s = text.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin;
    try { bin = (root.atob ? root.atob(s) : Buffer.from(s, "base64").toString("binary")); }
    catch (e) { throw new LinkError("broken"); }
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  // A small raw DEFLATE reader (RFC 1951) for browsers without DecompressionStream("deflate-raw"),
  // which arrived in Safari 16.4, Chrome 103 and Firefox 113.
  var LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  var LEXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  var DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  var DEXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  var ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

  function inflateRawSmall(src) {
    var pos = 0, buf = 0, cnt = 0, out = new Uint8Array(Math.min(MAX_OUT, Math.max(1024, src.length * 4))), len = 0;
    function bits(n) {
      while (cnt < n) {
        if (pos >= src.length) throw new LinkError("broken");
        buf |= src[pos++] << cnt; cnt += 8;
      }
      var v = buf & ((1 << n) - 1); buf >>>= n; cnt -= n; return v;
    }
    function put(b) {
      if (len >= out.length) {
        if (out.length >= MAX_OUT) throw new LinkError("broken");
        var bigger = new Uint8Array(Math.min(MAX_OUT, out.length * 2)); bigger.set(out); out = bigger;
      }
      out[len++] = b;
    }
    function table(lengths, n) {
      var count = new Uint16Array(16), offs = new Uint16Array(16), sym = new Uint16Array(n), i;
      for (i = 0; i < n; i++) count[lengths[i]]++;
      count[0] = 0;
      for (i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
      for (i = 0; i < n; i++) if (lengths[i]) sym[offs[lengths[i]]++] = i;
      return { count: count, sym: sym };
    }
    function decode(h) {
      var code = 0, first = 0, index = 0;
      for (var l = 1; l < 16; l++) {
        code |= bits(1);
        var c = h.count[l];
        if (code - first < c) return h.sym[index + code - first];
        index += c; first = (first + c) << 1; code <<= 1;
      }
      throw new LinkError("broken");
    }
    var fixedLen, fixedDist, last;
    do {
      last = bits(1);
      var type = bits(2), lit, dist, i;
      if (type === 0) {
        buf = 0; cnt = 0;
        if (pos + 4 > src.length) throw new LinkError("broken");
        var n = src[pos] | (src[pos + 1] << 8), nn = src[pos + 2] | (src[pos + 3] << 8); pos += 4;
        if (n !== (~nn & 0xffff) || pos + n > src.length) throw new LinkError("broken");
        for (i = 0; i < n; i++) put(src[pos++]);
        continue;
      }
      if (type === 1) {
        if (!fixedLen) {
          var fl = new Uint8Array(288);
          for (i = 0; i < 288; i++) fl[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
          var fd = new Uint8Array(30); fd.fill(5);
          fixedLen = table(fl, 288); fixedDist = table(fd, 30);
        }
        lit = fixedLen; dist = fixedDist;
      } else if (type === 2) {
        var nlen = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
        if (nlen > 286 || ndist > 30) throw new LinkError("broken");
        var cl = new Uint8Array(19);
        for (i = 0; i < ncode; i++) cl[ORDER[i]] = bits(3);
        var clt = table(cl, 19), all = new Uint8Array(nlen + ndist), k = 0;
        while (k < nlen + ndist) {
          var s = decode(clt);
          if (s < 16) { all[k++] = s; continue; }
          var rep, val = 0;
          if (s === 16) { if (!k) throw new LinkError("broken"); val = all[k - 1]; rep = 3 + bits(2); }
          else if (s === 17) rep = 3 + bits(3);
          else rep = 11 + bits(7);
          if (k + rep > nlen + ndist) throw new LinkError("broken");
          while (rep--) all[k++] = val;
        }
        lit = table(all.subarray(0, nlen), nlen); dist = table(all.subarray(nlen), ndist);
      } else {
        throw new LinkError("broken");
      }
      for (;;) {
        var sy = decode(lit);
        if (sy < 256) { put(sy); continue; }
        if (sy === 256) break;
        sy -= 257;
        if (sy >= 29) throw new LinkError("broken");
        var length = LBASE[sy] + bits(LEXT[sy]), ds = decode(dist);
        if (ds >= 30) throw new LinkError("broken");
        var back = DBASE[ds] + bits(DEXT[ds]);
        if (back > len) throw new LinkError("broken");
        while (length--) put(out[len - back]);
      }
    } while (!last);
    return out.subarray(0, len);
  }

  // The browser's own inflater, read in chunks and stopped as soon as the output passes MAX_OUT,
  // so a hostile link cannot make the tab inflate megabytes.
  function inflateRaw(bytes, forceSmall) {
    if (!forceSmall && typeof root.DecompressionStream === "function") {
      var stream;
      try { stream = new Blob([bytes]).stream().pipeThrough(new root.DecompressionStream("deflate-raw")); }
      catch (e) { stream = null; } // an older browser that knows only gzip and deflate
      if (stream) {
        var reader = stream.getReader(), parts = [], total = 0;
        var pump = function () {
          return reader.read().then(function (r) {
            if (r.done) {
              var out = new Uint8Array(total), at = 0;
              parts.forEach(function (p) { out.set(p, at); at += p.length; });
              return out;
            }
            total += r.value.length;
            if (total > MAX_OUT) {
              reader.cancel().catch(function () {});
              throw new LinkError("broken");
            }
            parts.push(r.value);
            return pump();
          });
        };
        return pump().catch(function (e) { throw e instanceof LinkError ? e : new LinkError("broken"); });
      }
    }
    return Promise.resolve().then(function () { return inflateRawSmall(bytes); });
  }

  function readLink(hash, forceSmall) {
    var text = String(hash || "").replace(/^#/, "");
    if (text.length > MAX_LINK) return Promise.reject(new LinkError("long"));
    try { text = decodeURIComponent(text); } catch (e) { /* keep it as it came */ }
    if (!text) return Promise.reject(new LinkError("empty"));
    // Trailing junk that a chat app may glue on is ignored: the data is only these characters.
    var m = /^(\d{1,3})\.([A-Za-z0-9_-]+)/.exec(text);
    if (!m) return Promise.reject(new LinkError("broken"));
    var version = +m[1];
    if (version > VERSION) return Promise.reject(new LinkError("newer"));
    if (version < 1) return Promise.reject(new LinkError("broken"));
    var bytes;
    try { bytes = fromBase64url(m[2]); } catch (e) { return Promise.reject(e); }
    return inflateRaw(bytes, forceSmall).then(function (raw) {
      var json;
      try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
      catch (e) { throw new LinkError("broken"); }
      if (!json || typeof json !== "object") throw new LinkError("broken");
      if (json.v > VERSION) throw new LinkError("newer");
      if (json.v !== VERSION) throw new LinkError("broken");
      return clean(json);
    });
  }

  // ---- Checking ---------------------------------------------------------------------------------

  var KINDS = { r: "Restaurant", c: "Cafe", b: "Bar", m: "Museum", s: "Sight", k: "Market", h: "Shop", o: "Place" };

  function str(v, max) {
    return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
  }
  function int(v, lo, hi) { return typeof v === "number" && Math.floor(v) === v && v >= lo && v <= hi ? v : null; }
  function cc(v) { return typeof v === "string" && /^[A-Z]{2}$/.test(v) ? v : null; }
  // A typed place's own spot, at most 4 decimals (about 10 m).
  function spot(v) {
    if (!Array.isArray(v) || v.length !== 2) return null;
    var lat = v[0], lng = v[1];
    if (typeof lat !== "number" || typeof lng !== "number" || !isFinite(lat) || !isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return [Math.round(lat * 1e4) / 1e4, Math.round(lng * 1e4) / 1e4];
  }
  function day(v) {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    var t = Date.UTC(+v.slice(0, 4), +v.slice(5, 7) - 1, +v.slice(8, 10));
    return isNaN(t) ? null : t;
  }

  function clean(d) {
    var first = day(d.d), budget = 400;
    var towns = (Array.isArray(d.r) ? d.r : []).slice(0, 200).map(function (r) {
      r = r && typeof r === "object" ? r : {};
      var places = (Array.isArray(r.p) ? r.p : []).slice(0, 120).map(function (p) {
        p = p && typeof p === "object" ? p : {};
        var id = typeof p.i === "string" && /^[A-Za-z0-9]{4,40}$/.test(p.i) ? p.i : null;
        return {
          id: id,
          // An Apple place's name comes from Apple when the page opens, never from the link.
          name: id ? "" : str(p.n, 120),
          kind: KINDS[p.k] ? p.k : "o",
          tip: str(p.t, 180),
          day: first !== null ? int(p.w, 0, 3660) : null,
          at: id ? null : spot(p.l)
        };
      }).filter(function (p) { return (p.name || p.id) && budget-- > 0; });
      return {
        name: str(r.n, 80),
        cc: cc(r.c),
        a: first !== null ? int(r.a, 0, 3660) : null,
        b: first !== null ? int(r.b, 0, 3660) : null,
        out: r.o === 1,
        connection: r.x === 1,
        months: (Array.isArray(r.h) ? r.h : []).filter(function (m) {
          return typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
        }).slice(0, 24).sort(),
        places: places
      };
    }).filter(function (r) { return r.name || r.places.length; });
    var part = Array.isArray(d.q) && int(d.q[0], 1, 99) && int(d.q[1], 2, 99) && d.q[0] <= d.q[1] ? [d.q[0], d.q[1]] : null;
    return {
      scope: { t: 1, c: 1, p: 1, l: 1 }[d.s] ? d.s : "t",
      title: str(d.t, 80),
      cc: cc(d.c),
      first: first,
      journeys: int(d.j, 1, 999),
      part: part,
      towns: towns
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { readLink: readLink, inflateRawSmall: inflateRawSmall, fromBase64url: fromBase64url, clean: clean,
      MAX_LINK: MAX_LINK, MAX_OUT: MAX_OUT };
  }
  if (typeof document === "undefined") return;

  // ---- Words and dates ----------------------------------------------------------------------------

  var DAY = 86400000;
  var MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  var WEEKDAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  var regionNames = null;
  try { regionNames = new Intl.DisplayNames(["en"], { type: "region" }); } catch (e) { regionNames = null; }
  function countryName(code) {
    if (!code) return "";
    try { return (regionNames && regionNames.of(code)) || code; } catch (e) { return code; }
  }
  function dateOf(offset, data) { return new Date(data.first + offset * DAY); }
  function md(t) { return MONTHS[t.getUTCMonth()] + " " + t.getUTCDate(); }
  // Ranges use a spaced en dash, as on the rest of the site: "Aug 8 – 21".
  function range(a, b, data, withYear) {
    var x = dateOf(a, data), y = dateOf(b, data), yr = withYear ? ", " + y.getUTCFullYear() : "";
    if (a === b) return md(x) + yr;
    if (x.getUTCFullYear() !== y.getUTCFullYear()) return md(x) + ", " + x.getUTCFullYear() + " – " + md(y) + yr;
    if (x.getUTCMonth() === y.getUTCMonth()) return md(x) + " – " + y.getUTCDate() + yr;
    return md(x) + " – " + md(y) + yr;
  }
  function monthText(m) { return MONTHS[+m.slice(5, 7) - 1] + " " + m.slice(0, 4); }
  function list(words) {
    try { return new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(words); }
    catch (e) { return words.join(", "); }
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function flagEmoji(code) {
    return String.fromCodePoint(0x1F1E6 + code.charCodeAt(0) - 65, 0x1F1E6 + code.charCodeAt(1) - 65);
  }

  // ---- Map links --------------------------------------------------------------------------------

  function q(params) {
    return Object.keys(params).map(function (k) { return k + "=" + encodeURIComponent(params[k]); }).join("&");
  }
  // Apple Maps for every place: an Apple place by its Place ID; a typed place at the traveller's own
  // spot with their own name, or else as a search for their name in the country.
  function appleMaps(place, town) {
    if (place.id) return "https://maps.apple.com/place?" + q({ "place-id": place.id });
    if (place.at) return "https://maps.apple.com/place?" + q({ coordinate: place.at.join(","), name: place.name });
    return "https://maps.apple.com/search?" + q({ query: [place.name, countryName(town.cc)].filter(Boolean).join(", ") });
  }
  // Google Maps only for a place the traveller named themselves. The search is their own name plus
  // the country's name, which comes from the ISO code, so no Apple data goes into it.
  function googleMaps(place, town) {
    if (place.id || !place.name) return null;
    return "https://www.google.com/maps/search/?" + q({ api: 1, query: [place.name, countryName(town.cc)].filter(Boolean).join(", ") });
  }

  // ---- Apple's names and map: MapKit JS --------------------------------------------------------------

  // Apple's script is loaded only when there is a token, and only once. It comes from Apple's own
  // address, as Apple's documentation shows (Loading the latest version of MapKit JS), and is set up
  // with mapkit.init and the token above. Not yet tried against Apple: that needs the token.
  var mapKitLoad = null, appleBroke = null, darkQuery = root.matchMedia ? root.matchMedia("(prefers-color-scheme: dark)") : null;

  function inTime(promise) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error("Apple did not answer in time")); }, APPLE_WAIT);
      promise.then(function (v) { clearTimeout(timer); resolve(v); }, function (e) { clearTimeout(timer); reject(e); });
    });
  }

  function mapKit() {
    if (mapKitLoad) return mapKitLoad;
    mapKitLoad = inTime(new Promise(function (resolve, reject) {
      root.__atlasedMapKitReady = function () {
        try { delete root.__atlasedMapKitReady; } catch (e) { root.__atlasedMapKitReady = undefined; }
        var mk = root.mapkit;
        if (!mk) { reject(new Error("MapKit JS did not start")); return; }
        mk.init({ authorizationCallback: function (done) { done(MAPKIT_TOKEN); } });
        // A refused token, or Apple's daily limit, arrives as an error event. The page then goes on
        // without Apple, as it does with no token.
        mk.addEventListener("error", function () { if (appleBroke) appleBroke(); });
        resolve(mk);
      };
      var s = document.createElement("script");
      s.src = "https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.core.js";
      s.async = true;
      s.crossOrigin = "anonymous";
      s.setAttribute("data-callback", "__atlasedMapKitReady");
      s.setAttribute("data-libraries", "map,annotations,services");
      s.onerror = function () { reject(new Error("MapKit JS could not load")); };
      document.head.appendChild(s);
    }));
    return mapKitLoad;
  }

  // One PlaceLookup.getPlace call for each Place ID. A place Apple can't find keeps its kind.
  function lookUp(mk, ids) {
    var lookup = new mk.PlaceLookup(), found = {};
    return inTime(Promise.all(ids.map(function (id) {
      return new Promise(function (done) {
        try {
          lookup.getPlace(id, function (error, place) {
            if (!error && place && place.name && place.coordinate) {
              found[id] = { name: String(place.name), at: [place.coordinate.latitude, place.coordinate.longitude] };
            }
            done();
          });
        } catch (e) { done(); }
      });
    }))).then(function () { return found; });
  }

  // An orange dot for each place. The dot hangs from the middle of its box's bottom edge, which is
  // where MapKit JS puts the coordinate, so it sits centred on the place.
  function dot() {
    var box = el("span", "pin-box");
    box.appendChild(el("span", "pin"));
    return box;
  }

  var shownMap = null;
  function showMap(mk, box, points) {
    box.hidden = false; // MapKit JS needs the box on screen to size the map
    var map = new mk.Map(box, {
      colorScheme: darkQuery && darkQuery.matches ? mk.Map.ColorSchemes.Dark : mk.Map.ColorSchemes.Light,
      showsMapTypeControl: false,
      showsCompass: mk.FeatureVisibility.Hidden,
      isRotationEnabled: false,
      pointOfInterestFilter: mk.PointOfInterestFilter.excludingAllCategories
    });
    shownMap = { mk: mk, map: map };
    map.showItems(points.map(function (p) {
      return new mk.Annotation(new mk.Coordinate(p.at[0], p.at[1]), dot, { title: p.name });
    }), { animate: false, padding: new mk.Padding(36, 36, 36, 36), minimumSpan: new mk.CoordinateSpan(0.02, 0.02) });
  }
  function dropMap() {
    if (shownMap) { try { shownMap.map.destroy(); } catch (e) { /* already gone */ } }
    shownMap = null;
    var box = document.getElementById("map");
    box.hidden = true; box.textContent = "";
  }
  // The map follows the phone from light to dark and back.
  if (darkQuery) {
    var follow = function () {
      if (shownMap) shownMap.map.colorScheme = darkQuery.matches ? shownMap.mk.Map.ColorSchemes.Dark : shownMap.mk.Map.ColorSchemes.Light;
    };
    if (darkQuery.addEventListener) darkQuery.addEventListener("change", follow);
    else if (darkQuery.addListener) darkQuery.addListener(follow);
  }

  // ---- Icons (line drawings after the app's SF Symbols) -------------------------------------------

  var ICONS = {
    r: '<path d="M5.5 3v5a2.5 2.5 0 0 0 5 0V3M8 3v18M17.5 21V3c-2.3 1.4-3.5 4.2-3.5 8 0 1.3.7 2 2 2h1.5"/>',
    c: '<path d="M5 9h11v3.5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M16 10.5h1.2a2.3 2.3 0 0 1 0 4.6H15"/><path d="M3.5 20.5h15"/><path d="M8.5 3.5c-.6.8-.6 1.7 0 2.5M12.5 3.5c-.6.8-.6 1.7 0 2.5"/>',
    b: '<path d="M7.5 3h9c0 4.6-1.8 7.5-4.5 7.5S7.5 7.6 7.5 3z"/><path d="M12 10.5V20.5M8 20.5h8"/>',
    m: '<path d="M3.5 9 12 4l8.5 5z"/><path d="M6 11.5v6M10 11.5v6M14 11.5v6M18 11.5v6M4.5 20.5h15"/>',
    s: '<rect x="5" y="3.5" width="4" height="5" rx="1"/><rect x="15" y="3.5" width="4" height="5" rx="1"/><path d="M3.5 11a2.5 2.5 0 0 1 2.5-2.5h2a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 18zM13.5 11a2.5 2.5 0 0 1 2.5-2.5h2a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-2a2.5 2.5 0 0 1-2.5-2.5zM10.5 12.5h3"/>',
    k: '<path d="M3 10.5h18"/><path d="M4.5 10.5 6 19a1.6 1.6 0 0 0 1.6 1.3h8.8A1.6 1.6 0 0 0 18 19l1.5-8.5"/><path d="M7.5 10.5a4.5 4.5 0 0 1 9 0M9.5 13.5v4M14.5 13.5v4"/>',
    h: '<path d="M5.5 8h13l-.9 11.2a1.5 1.5 0 0 1-1.5 1.3H7.9a1.5 1.5 0 0 1-1.5-1.3z"/><path d="M9 10.5V7a3 3 0 0 1 6 0v3.5"/>',
    o: '<circle cx="12" cy="7.5" r="4"/><path d="M12 11.5V21"/>'
  };
  var ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 16 16 8M10 8h6v6"/></svg>';

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }
  function icon(kind) {
    var span = el("span", "kind");
    span.setAttribute("role", "img");
    span.setAttribute("aria-label", KINDS[kind]);
    span.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[kind] + "</svg>"; // fixed markup, no link data
    return span;
  }
  // Round flags from one file holding all 249 (../assets/flags.js), loaded on every open, so the
  // server never learns which countries a list covers. An unknown code gets the emoji in a circle.
  function flag(code, size) {
    var wrap = el("span", "flag");
    wrap.style.width = wrap.style.height = size + "px";
    var svg = root.AtlasedFlags && root.AtlasedFlags[code.toLowerCase()];
    if (svg) {
      var img = new Image();
      img.alt = countryName(code);
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      wrap.appendChild(img);
    } else {
      wrap.textContent = flagEmoji(code);
      wrap.classList.add("emoji");
      wrap.style.fontSize = Math.round(size * 0.72) + "px";
    }
    return wrap;
  }

  // ---- Rendering --------------------------------------------------------------------------------

  var waiting = []; // rows whose name Apple has yet to give: [place, link element]

  function placeRow(place, town, showDay, data) {
    var li = el("li", "place");
    li.appendChild(icon(place.kind));
    var txt = el("div", "txt");
    var a = el("a", "name");
    a.href = appleMaps(place, town);
    if (place.id) {
      a.textContent = KINDS[place.kind];
      a.classList.add("pending");
      waiting.push([place, a]);
    } else {
      a.textContent = place.name;
    }
    txt.appendChild(a);
    if (place.tip) txt.appendChild(el("p", "tip", place.tip));
    if (showDay && place.day !== null) txt.appendChild(el("p", "meta", md(dateOf(place.day, data))));
    var g = googleMaps(place, town);
    if (g) {
      var ga = el("a", "alt", "Google Maps");
      ga.href = g;
      txt.appendChild(ga);
    }
    li.appendChild(txt);
    var go = el("span", "go");
    go.innerHTML = ARROW;
    li.appendChild(go);
    return li;
  }

  function placesList(town, data, showDay) {
    var ul = el("ul", "places");
    town.places.forEach(function (p) {
      var dayDiffers = p.day !== null && !(town.a !== null && town.a === town.b && p.day === town.a);
      ul.appendChild(placeRow(p, town, showDay && dayDiffers, data));
    });
    return ul;
  }

  function hero(data) {
    var box = document.getElementById("hero");
    var towns = data.towns, places = 0, countries = [], cities = {};
    towns.forEach(function (t) {
      places += t.places.length;
      if (t.cc && countries.indexOf(t.cc) < 0) countries.push(t.cc);
      if (t.name && !t.connection) cities[t.name + "|" + t.cc] = 1;
    });
    var nCities = Object.keys(cities).length;
    var title = "", eyebrow = "", when = "", sum = [];
    var placesWord = places ? plural(places, "place", "places") : "";
    if (data.scope === "l") {
      title = "Loved places in " + countryName(data.cc || countries[0]);
      var years = [];
      towns.forEach(function (t) { t.months.forEach(function (m) { var y = m.slice(0, 4); if (years.indexOf(y) < 0) years.push(y); }); });
      when = list(years.sort()); // oldest first, as in each town's months
      sum = [placesWord, plural(nCities, "city", "cities")];
      if (data.journeys) sum.push(plural(data.journeys, "journey", "journeys"));
    } else {
      var a = null, b = null;
      towns.forEach(function (t) {
        if (t.a !== null && (a === null || t.a < a)) a = t.a;
        if (t.b !== null && (b === null || t.b > b)) b = t.b;
      });
      if (data.first !== null && a !== null) when = range(a, b, data, true);
      if (data.scope === "p") {
        // One town: its own name, with the trip's title above it when the traveller left it on.
        title = (towns[0] && towns[0].name) || countryName(countries[0]);
        eyebrow = data.title && data.title !== title ? "From " + data.title : "";
        // Every page leads with the number of places: "9 places · 6 days · Taiwan".
        sum = [placesWord];
        if (a !== null) sum.push(plural(b - a + 1, "day", "days"));
        if (countries.length === 1) sum.push(countryName(countries[0]));
        a = null; // the days are in already
      } else if (data.scope === "c") {
        title = countryName(data.cc || countries[0]);
        eyebrow = data.title && data.title !== title ? "From " + data.title : "";
        sum = [placesWord, plural(nCities, "city", "cities")];
      } else {
        title = data.title || list(countries.map(countryName)) || "A trip";
        sum = [placesWord, plural(nCities, "city", "cities")];
      }
      if (a !== null) sum.push(plural(b - a + 1, "day", "days"));
    }
    if (data.part) eyebrow = [eyebrow, "Part " + data.part[0] + " of " + data.part[1]].filter(Boolean).join(" · ");
    if (eyebrow) box.appendChild(el("p", "eyebrow", eyebrow));
    var h1 = el("h1", "", title);
    if (countries.length === 1) {
      // One country: its flag sits beside the title, as on the share picture.
      var top = el("div", "top");
      top.appendChild(h1);
      top.appendChild(flag(countries[0], 40));
      box.appendChild(top);
    } else {
      box.appendChild(h1);
    }
    if (when) box.appendChild(el("p", "when", when));
    sum = sum.filter(Boolean);
    if (sum.length) box.appendChild(el("p", "sum", sum.join(" · ")));
    if (countries.length > 1) {
      var row = el("div", "flags");
      countries.slice(0, 12).forEach(function (c) { row.appendChild(flag(c, 30)); });
      box.appendChild(row);
    }
    document.title = title + " · Atlased";
  }

  function renderLoved(data, listBox) {
    data.towns.forEach(function (t) {
      var sec = el("section", "town");
      var head = el("div", "head");
      head.appendChild(el("h2", "", t.name));
      if (t.months.length) head.appendChild(el("span", "dates", t.months.map(monthText).join(" · ")));
      sec.appendChild(head);
      sec.appendChild(placesList(t, data, false));
      listBox.appendChild(sec);
    });
  }

  function renderTown(data, listBox) {
    // One town: its places by the day they were visited.
    var groups = [], byDay = {};
    data.towns.forEach(function (town) {
      town.places.forEach(function (p) {
        var key = p.day === null ? "none" : String(p.day);
        if (!byDay[key]) { byDay[key] = { day: p.day, town: town, places: [] }; groups.push(byDay[key]); }
        byDay[key].places.push(p);
      });
    });
    groups.forEach(function (g) {
      var sec = el("section", "town");
      if (g.day !== null && data.first !== null) {
        var d = dateOf(g.day, data);
        var head = el("div", "head");
        head.appendChild(el("h2", "small", WEEKDAYS[d.getUTCDay()] + ", " + md(d)));
        sec.appendChild(head);
      }
      sec.appendChild(placesList({ name: g.town.name, cc: g.town.cc, a: null, b: null, places: g.places }, data, false));
      listBox.appendChild(sec);
    });
  }

  function renderTrip(data, listBox) {
    var ol = el("ol", "trip"), seen = {}, towns = data.towns;
    towns.forEach(function (t, i) {
      var li = el("li", "stop");
      if (t.out) li.classList.add("out");
      if (t.out && towns[i + 1] && towns[i + 1].out) li.classList.add("joins");
      if (i === 0) li.classList.add("first");
      if (i === towns.length - 1) li.classList.add("last");
      var newCountry = t.cc && !seen[t.cc];
      if (t.cc) seen[t.cc] = 1;
      var mark = el("span", "mark");
      if (newCountry) mark.appendChild(flag(t.cc, t.out ? 20 : 24));
      else mark.appendChild(el("span", "dot"));
      li.appendChild(mark);
      var body = el("div", "body");
      var head = el("div", "head");
      var h2 = el("h2", "", t.name || countryName(t.cc));
      if (newCountry && t.name && towns.length > 1 && data.scope === "t") {
        h2.appendChild(el("span", "country", ", " + countryName(t.cc)));
      }
      head.appendChild(h2);
      var label = t.out ? "Day out" : t.connection ? "Connection" : "";
      var when = data.first !== null && t.a !== null ? range(t.a, t.b === null ? t.a : t.b, data, false) : "";
      var dates = [label, when].filter(Boolean).join(" · ");
      if (dates) head.appendChild(el("span", "dates", dates));
      body.appendChild(head);
      if (t.places.length) body.appendChild(placesList(t, data, true));
      li.appendChild(body);
      ol.appendChild(li);
    });
    listBox.appendChild(ol);
  }

  // Apple's names into the rows, and the places on an Apple map above them. Typed places with the
  // traveller's own spot go on the map too. Apple's names are shown only once the Apple map is up
  // beside them, and they leave with it.
  var ownPlaces = [], asked = 0;
  function askApple() {
    var mapBox = document.getElementById("map"), source = document.getElementById("source");
    var rows = waiting.slice(), ids = [], own = [], run = ++asked;
    rows.forEach(function (r) { if (ids.indexOf(r[0].id) < 0) ids.push(r[0].id); });
    ownPlaces.forEach(function (p) { if (p.at) own.push({ id: null, name: p.name, at: p.at }); });

    // No token, no answer, a refused token or no network: each Apple place keeps its kind, in gray,
    // and still opens in Apple Maps by its Place ID. There is no map, and nothing is said about it.
    function without() {
      if (run !== asked) return;
      appleBroke = null;
      dropMap();
      source.hidden = true;
      rows.forEach(function (r) {
        r[1].textContent = KINDS[r[0].kind];
        r[1].classList.remove("pending");
        r[1].classList.add("unnamed");
      });
    }
    if (!MAPKIT_TOKEN || (!ids.length && !own.length)) { without(); return; }

    appleBroke = without;
    mapKit().then(function (mk) {
      return lookUp(mk, ids).then(function (found) {
        if (run !== asked) return;
        var points = [];
        ids.forEach(function (id) { if (found[id]) points.push({ id: id, name: found[id].name, at: found[id].at }); });
        points = points.concat(own);
        if (!points.length) throw new Error("Apple found none of the places");
        showMap(mk, mapBox, points);
        source.hidden = false;
        rows.forEach(function (r) {
          var hit = found[r[0].id];
          r[1].textContent = hit ? hit.name : KINDS[r[0].kind];
          r[1].classList.remove("pending");
          if (!hit) r[1].classList.add("unnamed");
        });
      });
    }).catch(without);
  }

  function showError(kind) {
    var box = document.getElementById("hero");
    box.classList.add("error");
    var words = {
      empty: ["This link has no places in it", "Ask your friend to share it again from Atlased."],
      newer: ["This page can't open this link yet", "Try again later."],
      long: ["This link is too long", "Ask your friend to share fewer places in one link."],
      broken: ["This link is incomplete", "Part of it may have been cut off when it was copied. Ask your friend to send it again."]
    }[kind] || ["This link could not be opened", "Ask your friend to send it again."];
    box.appendChild(el("h1", "", words[0]));
    box.appendChild(el("p", "sum", words[1]));
  }

  var opens = 0;
  function start() {
    var listBox = document.getElementById("list"), box = document.getElementById("hero");
    var hint = document.getElementById("hint"), open = ++opens;
    function clear() {
      listBox.textContent = ""; box.textContent = ""; box.classList.remove("error");
      asked++; appleBroke = null; dropMap(); hint.hidden = true;
      document.getElementById("source").hidden = true;
      waiting = []; ownPlaces = [];
    }
    clear();
    readLink(location.hash).then(function (data) {
      if (open !== opens) return; // a newer link was opened meanwhile
      if (!data.towns.length) throw new LinkError("empty");
      data.towns.forEach(function (t) { t.places.forEach(function (p) { if (!p.id) ownPlaces.push(p); }); });
      hero(data);
      if (data.scope === "l") renderLoved(data, listBox);
      else if (data.scope === "p") renderTown(data, listBox);
      else renderTrip(data, listBox);
      hint.hidden = !listBox.querySelector(".place");
      document.documentElement.classList.add("ready");
      askApple();
    }).catch(function (e) {
      if (open !== opens) return;
      clear();
      showError(e instanceof LinkError ? e.kind : "broken");
      document.documentElement.classList.add("ready");
    });
  }

  window.addEventListener("hashchange", start);
  start();
})(typeof window !== "undefined" ? window : globalThis);
