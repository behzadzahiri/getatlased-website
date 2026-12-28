/* Atlased share link page. The list travels in the link after "#", which browsers never send to the
   server. Format: #1.<base64url of raw DEFLATE of the payload JSON>. Everything in it is treated as
   untrusted: it is checked field by field and only ever written as text.

   Apple's rules shape the page. The link carries Apple Place IDs, never Apple's names or coordinates.
   The page asks Apple for each name with MapKit JS and shows the places on an Apple map beside them
   (Apple Developer Program License Agreement, Attachment 6, sections 1.1, 2.4 and 2.5). Names the
   traveller typed are their own and go in the link as they wrote them. Without Apple (no token, no
   answer, offline) the list still works: each Apple place shows its kind and keeps its Map button. */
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
  // kind in gray ("Museum") and still has its Map button.
  var MAPKIT_TOKEN = "eyJraWQiOiJERFRENzNUR1VaIiwidHlwIjoiSldUIiwiYWxnIjoiRVMyNTYifQ.eyJpc3MiOiJGNDhCTDQ4OFdZIiwiaWF0IjoxNzk2MDgzNjc3LCJvcmlnaW4iOiJnZXRhdGxhc2VkLmNvbSIsInNjb3BlIjoibWFwa2l0X2pzIn0.jzwbjG1jzdsvjdOuLIqcm_EbKhJN2tzz977HT0hGrxqvDMtPUOWRl87kKW2vMbeeEzEhepgHeRf-bJ1H_np2zg";
  var APPLE_WAIT = 12000;   // milliseconds to wait for Apple's script, and then for its answers
  var APPLE_FIRST = 1500;   // after this the answers that came are shown, and late ones join them
  var APPLE_SLOT = 2000;    // after this a silent lookup no longer keeps the next place waiting

  // ---- Decoding -------------------------------------------------------------------------------

  function LinkError(kind) { this.kind = kind; }

  function fromBase64url(text) {
    var s = text.replace(/-/g, "+").replace(/_/g, "/");
    if (s.length % 4 === 1) s = s.slice(0, -1); // no data has this length: the last letter came from outside the link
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
        // It refuses a link with a letter too many at its end. The page's own reader stops where the
        // list ends, within the same size.
        return pump().catch(function (e) {
          if (e instanceof LinkError) throw e;
          return inflateRawSmall(bytes);
        });
      }
    }
    return Promise.resolve().then(function () { return inflateRawSmall(bytes); });
  }

  function readLink(hash, forceSmall) {
    var text = String(hash || "").replace(/^#/, "");
    if (text.length > MAX_LINK) return Promise.reject(new LinkError("long"));
    try { text = decodeURIComponent(text); } catch (e) { /* keep it as it came */ }
    if (!text) return Promise.reject(new LinkError("empty"));
    // Trailing junk that a chat app may glue on is ignored: the data is only these characters, and
    // it says itself where it ends, so a "_" or a word stuck to it does no harm either.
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

  // The kinds the app has, by their letter in the link.
  var KINDS = {
    r: "Restaurant", c: "Café", b: "Bar", m: "Museum", s: "Sight", p: "Park", k: "Market", h: "Shop",
    l: "Hotel or resort", g: "Gym", o: "Place"
  };
  var MAX_PLACES = 500; // more than any link of the app's can hold (2,000 bytes)

  // Plain words out of whatever the link holds: no control characters, no marks that turn the text
  // round, no half emoji, and at most `max` characters. A note keeps its line breaks.
  function words(v, max, lines) {
    if (typeof v !== "string") return "";
    var s = "";
    Array.from(v.slice(0, max * 4).replace(/\r\n/g, "\n")).forEach(function (ch) {
      var c = ch.codePointAt(0);
      if (c >= 0xd800 && c <= 0xdfff) return;                                   // half of a pair
      if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return; // turns the text round
      if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) s += lines ? "\n" : " ";
      else s += c < 32 || (c > 126 && c < 160) ? " " : ch;
    });
    s = s.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n")
      .replace(/(\p{M}{5})\p{M}+/gu, "$1");
    s = Array.from(s.trim()).slice(0, max).join("").trim();
    return /[^\s\u200b-\u200f\u2060-\u2064\ufeff\u2800\u3164]/.test(s) ? s : "";
  }
  function object(v) { return v && typeof v === "object" ? v : {}; }
  function array(v) { return Array.isArray(v) ? v : []; }
  function cc(v) { return typeof v === "string" && /^[A-Z]{2}$/.test(v) && v !== "ZZ" ? v : null; }

  // { v: 1, r: [{ n: town, c: its country, p: [{ i: Apple Place ID, or n: a typed name, k: kind, t: note }] }] }
  // One country for the whole list (a top-level "c") is read too. Anything else in the link, such as
  // a date, is left alone and never shown. A note is never cut: the app says a list fits by the link's
  // length alone, and MAX_OUT already refuses a link that swells too far.
  function clean(d) {
    var left = MAX_PLACES, country = cc(d.c);
    var towns = array(d.r).slice(0, MAX_PLACES).map(function (r) {
      r = object(r);
      var places = [];
      array(r.p).slice(0, MAX_PLACES).forEach(function (p) {
        p = object(p);
        var id = typeof p.i === "string" && /^I[0-9A-F]{8,32}$/.test(p.i) ? p.i : null;
        // An Apple place's name comes from Apple when the page opens, never from the link.
        var name = id ? "" : words(p.n, 120);
        if ((!id && !name) || left <= 0) return;
        left--;
        places.push({
          id: id, name: name,
          kind: typeof p.k === "string" && Object.prototype.hasOwnProperty.call(KINDS, p.k) ? p.k : "o",
          note: words(p.t, MAX_OUT, true)
        });
      });
      return { name: words(r.n, 80), cc: cc(r.c) || country, places: places };
    }).filter(function (r) { return r.places.length; });
    return { towns: towns };
  }

  // ---- Map links --------------------------------------------------------------------------------

  var OWN_NAMES = { HK: "Hong Kong", MO: "Macao" };
  var regionNames = null;
  try { regionNames = new Intl.DisplayNames(["en"], { type: "region" }); } catch (e) { regionNames = null; }
  function countryName(code) {
    if (!code) return "";
    try { return OWN_NAMES[code] || (regionNames && regionNames.of(code)) || code; } catch (e) { return code; }
  }

  // iPhone, iPad (which calls itself a Mac) and Mac have Apple Maps. Everything else gets Google Maps.
  function hasAppleMaps(agent) { return /iPhone|iPad|iPod|Macintosh/.test(agent || ""); }

  function plain(s) {
    s = s.toLowerCase();
    return s.normalize ? s.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : s;
  }
  // "Tokyo Tower, 4-2-8 Shibakoen, Minato, Tokyo", as the PDF guide asks. The town is not said twice,
  // and without an address the country is said too.
  function question(name, address, town) {
    var parts = [name];
    if (address) {
      parts.push(address);
      if (town.name && plain(address).slice(-town.name.length - 1).indexOf(plain(town.name)) < 0) parts.push(town.name);
    } else {
      if (town.name && plain(town.name) !== plain(name)) parts.push(town.name);
      parts.push(countryName(town.cc));
    }
    return parts.filter(Boolean).join(", ");
  }

  // The one Map button. `apple` is Apple's answer for the place (its name and address), once there is
  // one. Apple devices open an Apple place by its Place ID. Elsewhere Google Maps searches for it by
  // name, and until Apple has given the name, Apple Maps' own web page shows the place.
  function mapLink(place, town, apple, onApple) {
    if (place.id && (onApple || !apple)) {
      return { app: "Apple Maps", url: "https://maps.apple.com/place?place-id=" + encodeURIComponent(place.id) };
    }
    var ask = encodeURIComponent(question(apple ? apple.name : place.name, apple ? apple.address : "", town));
    return onApple ? { app: "Apple Maps", url: "https://maps.apple.com/?q=" + ask }
      : { app: "Google Maps", url: "https://www.google.com/maps/search/?api=1&query=" + ask };
  }

  // Apple's address, short: "4-2-8 Shibakoen, Minato". The town is above it already.
  function shortAddress(place, town) {
    var street = words(place.fullThoroughfare, 120);
    if (!street) {
      // Only the whole address: without a Japanese one's postcode in front, or a last part that says
      // the country again ("Japan 105-0011").
      var parts = words(place.formattedAddress, 200).replace(/^\u3012\d{3}-?\d{4},? */, "").split(", ");
      if (parts.length > 1 && town.cc && plain(parts[parts.length - 1]).indexOf(plain(countryName(town.cc))) === 0) parts.pop();
      return plain(parts.join(", ")) === plain(town.name) ? "" : parts.join(", ");
    }
    var area = [place.subLocality, place.locality].map(function (a) { return words(a, 60); }).filter(function (a) {
      return a && plain(a) !== plain(town.name) && plain(street).indexOf(plain(a)) < 0;
    })[0];
    return area ? street + ", " + area : street;
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { readLink: readLink, inflateRawSmall: inflateRawSmall, fromBase64url: fromBase64url, clean: clean,
      mapLink: mapLink, hasAppleMaps: hasAppleMaps, shortAddress: shortAddress, MAX_LINK: MAX_LINK, MAX_OUT: MAX_OUT, MAX_PLACES: MAX_PLACES };
  }
  if (typeof document === "undefined") return;

  var agent = root.navigator ? root.navigator.userAgent : "";
  var ON_APPLE = hasAppleMaps(agent);
  // On a computer a map opens in a new tab, so the list stays. A phone hands over to its maps app.
  var NEW_TAB = !/Android|Mobile|iPhone|iPad|iPod/.test(agent) && !(root.navigator && root.navigator.maxTouchPoints > 1);

  // ---- Apple's names and map: MapKit JS --------------------------------------------------------------

  // Apple's script is loaded only when there is a token and an Apple place, and only once. It comes
  // from Apple's own address, as Apple's documentation shows (Loading the latest version of MapKit JS).
  // Without a network it is asked for again the next time, and MapKit JS that could not start is
  // started again: it does not do that by itself.
  var mapKitReady = null, mapKitLoad = null, mapKitDown = false, appleBroke = null, askAgain = null;
  var darkQuery = root.matchMedia ? root.matchMedia("(prefers-color-scheme: dark)") : null;

  function startMapKit() {
    mapKitDown = false;
    mapKitReady.init({ authorizationCallback: function (done) { done(MAPKIT_TOKEN); } });
  }
  function mapKit() {
    if (mapKitReady) {
      if (mapKitDown) startMapKit();
      return Promise.resolve(mapKitReady);
    }
    if (mapKitLoad) return mapKitLoad;
    mapKitLoad = new Promise(function (resolve, reject) {
      function fail(why) { mapKitLoad = null; reject(new Error(why)); }
      setTimeout(function () { fail("Apple did not answer in time"); }, APPLE_WAIT);
      root.__atlasedMapKitReady = function () {
        var mk = root.mapkit;
        if (!mk) { fail("MapKit JS did not start"); return; }
        if (!mapKitReady) {
          mapKitReady = mk;
          // A refused token, Apple's daily limit and a lost network all arrive as an error event.
          mk.addEventListener("error", function (e) {
            mapKitDown = true;
            if (appleBroke) appleBroke(e && e.status);
          });
          startMapKit();
        }
        resolve(mk);
      };
      var s = document.createElement("script");
      s.src = "https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.core.js";
      s.async = true;
      s.crossOrigin = "anonymous";
      s.setAttribute("data-callback", "__atlasedMapKitReady");
      s.setAttribute("data-libraries", "map,annotations,services");
      s.onerror = function () { s.remove(); fail("MapKit JS could not load"); };
      document.head.appendChild(s);
    });
    return mapKitLoad;
  }
  root.addEventListener("online", function () { if (askAgain) askAgain(); });

  // One PlaceLookup.getPlace call for each Place ID, a few at a time. Each answer is handed on as it
  // comes, however late. One that is silent for APPLE_SLOT gives its turn to the next place. A place
  // Apple can't find keeps its kind. The end is every answer, or APPLE_WAIT.
  function lookUp(mk, ids, onPlace) {
    return new Promise(function (resolve) {
      var lookup = new mk.PlaceLookup(), next = 0, open = ids.length, over = false;
      function finish() { if (!over) { over = true; clearTimeout(timer); resolve(); } }
      var timer = setTimeout(finish, APPLE_WAIT);
      function ask() {
        if (over || next >= ids.length) return;
        var id = ids[next++], answered = false, passed = false, patience = setTimeout(pass, APPLE_SLOT);
        function pass() {
          if (passed) return;
          passed = true;
          clearTimeout(patience);
          ask();
        }
        function done(error, place) {
          if (answered) return;
          answered = true;
          if (!error && place && place.name && place.coordinate) onPlace(id, place);
          if (--open === 0) finish();
          pass();
        }
        try { lookup.getPlace(id, done); } catch (e) { done(e); }
      }
      for (var i = 0; i < 10; i++) ask();
    });
  }

  // One city: a pin with the kind's icon, and the number its row has. More cities, or many places: a
  // dot in the city's colour. MapKit JS puts the place at the middle of the element's bottom edge, so
  // the mark hangs half below its box and sits centred on the place.
  function pin(point) {
    var box = el("span", (point.number ? "pin-box " : "pin-box small ") + point.colour);
    var mark = el("span", "pin");
    if (point.number) {
      mark.innerHTML = svg(point.kind);
      point.pinBadge = mark.appendChild(el("b", "badge", String(point.number)));
    }
    box.appendChild(mark);
    return box;
  }

  // One place across town must not press the others into a heap: it stays on the map, outside the first
  // view, as in the PDF guide. Only for a few places in one city.
  function nearby(points) {
    function middle(numbers) { return numbers.sort(function (a, b) { return a - b; })[Math.floor(numbers.length / 2)]; }
    if (points.length < 4 || !points[0].number) return points;
    var lat = middle(points.map(function (p) { return p.at.latitude; })), lng = middle(points.map(function (p) { return p.at.longitude; }));
    function away(p) {
      return Math.hypot(p.at.latitude - lat, (p.at.longitude - lng) * Math.cos(lat * Math.PI / 180));
    }
    var usual = middle(points.map(away)), near = points.filter(function (p) { return away(p) <= Math.max(usual * 3, 0.01); });
    return near.length >= points.length * 0.75 ? near : points;
  }

  // The map of every place Apple has answered for. Called again when late answers come: `fresh` are the
  // places not on it yet. The view then widens to hold them, unless the visitor has moved the map.
  var shownMap = null;
  function showMap(mk, box, points, fresh) {
    if (!shownMap) {
      shownMap = { mk: mk, moved: false, map: new mk.Map(box, {
        colorScheme: darkQuery && darkQuery.matches ? mk.Map.ColorSchemes.Dark : mk.Map.ColorSchemes.Light,
        showsMapTypeControl: false,
        showsCompass: mk.FeatureVisibility.Hidden,
        isRotationEnabled: false,
        pointOfInterestFilter: mk.PointOfInterestFilter.excludingAllCategories
      }) };
    }
    function marks(some) { return some.map(function (p) { return p.mark; }); }
    points.forEach(function (p) { if (p.pinBadge) p.pinBadge.textContent = String(p.number); });
    fresh.forEach(function (p) {
      p.mark = new mk.Annotation(new mk.Coordinate(p.at.latitude, p.at.longitude), function () { return pin(p); }, { title: p.name });
    });
    var near = nearby(points), aside = shownMap.moved ? fresh : fresh.filter(function (p) { return near.indexOf(p) < 0; });
    if (aside.length) shownMap.map.addAnnotations(marks(aside));
    if (!shownMap.moved) {
      shownMap.map.showItems(marks(near), { animate: false, padding: new mk.Padding(36, 36, 36, 36), minimumSpan: new mk.CoordinateSpan(0.012, 0.012) });
    }
  }
  ["pointerdown", "wheel"].forEach(function (touch) {
    document.getElementById("map").addEventListener(touch, function () { if (shownMap) shownMap.moved = true; }, { capture: true, passive: true });
  });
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

  // ---- Icons ------------------------------------------------------------------------------------

  // Drawn for this page, after the ones in the app: Apple's own may not be used on the web. White on
  // the city's colour; "cut" is a hole that shows that colour.
  var ICONS = {
    r: '<path class="l" d="M5.4 3v5.4M8.2 3v5.4M11 3v5.4"/><path d="M4.5 7.6h7.4a3.7 3.7 0 0 1-7.4 0z"/><path class="l w" d="M8.2 10v10.4M17.3 13v7.4"/><path d="M18.5 2.2v11.9h-3.1c-.9 0-1.5-.6-1.5-1.5 0-4.7 1.2-8.6 4.6-10.4z"/>',
    c: '<path d="M4 7.5h12.6v5a5.5 5.5 0 0 1-5.5 5.5H9.5A5.5 5.5 0 0 1 4 12.5z"/><path class="l" d="M16.6 9.2h.9a2.5 2.5 0 0 1 0 5h-1.7M3.6 20.7h13.4"/>',
    b: '<path d="M6.9 2.6h10.2c.7 5.2-1.1 9.3-5.1 9.3S6.2 7.8 6.9 2.6z"/><path class="l" d="M12 11v9.5M8 20.9h8"/>',
    m: '<path d="M12 2.3 2.8 7.3v2.1h18.4V7.3z"/><path class="l w" d="M5.9 11.6v5M10 11.6v5M14 11.6v5M18.1 11.6v5"/><rect x="2.8" y="18.6" width="18.4" height="2.6" rx=".6"/>',
    s: '<path d="M5.6 3.6h3.5c.5 0 .9.4.9.9v1.7H4.7V4.5c0-.5.4-.9.9-.9zM14.9 3.6h3.5c.5 0 .9.4.9.9v1.7H14V4.5c0-.5.4-.9.9-.9z"/><path d="M4.6 7.4h5.5c.4 0 .7.3.7.7v1.7h2.4V8.1c0-.4.3-.7.7-.7h5.5c1.3 2.9 2.3 6.2 2.3 9.5a3.9 3.9 0 0 1-7.8.3v-3.7h-3.8v3.7a3.9 3.9 0 0 1-7.8-.3c0-3.3 1-6.6 2.3-9.5z"/>',
    p: '<circle cx="12" cy="7.2" r="5"/><circle cx="7.1" cy="11.5" r="4.3"/><circle cx="16.9" cy="11.5" r="4.3"/><rect x="7" y="10" width="10" height="5.8"/><path class="l w" d="M12 14v7"/>',
    k: '<path d="M2.6 9.2h18.8v2.2h-.8l-1.4 7.9a2 2 0 0 1-2 1.7H6.8a2 2 0 0 1-2-1.7l-1.4-7.9h-.8z"/><path class="l" d="M6.6 9.4 10 3.5M17.4 9.4 14 3.5"/><path class="l cut" d="M8.8 13.3v4.2M12 13.3v4.2M15.2 13.3v4.2"/>',
    h: '<path d="M5.7 7.7h12.6c.8 0 1.4.6 1.5 1.3l.8 10.1a1.9 1.9 0 0 1-1.9 2H5.3a1.9 1.9 0 0 1-1.9-2L4.2 9c.1-.7.7-1.3 1.5-1.3z"/><path class="l" d="M8.5 9V6.6a3.5 3.5 0 0 1 7 0V9"/>',
    l: '<path class="l" d="M2.9 5.2v14M21.1 15v4.2"/><path d="M2.9 12.3h18.2v4.3H2.9z"/><circle cx="7.2" cy="9" r="2.3"/><path d="M10.8 7.2h6.9a3.4 3.4 0 0 1 3.4 3.4v.8H10.8z"/>',
    g: '<rect x="5" y="5.8" width="3.6" height="12.4" rx="1.3"/><rect x="15.4" y="5.8" width="3.6" height="12.4" rx="1.3"/><path class="l w" d="M8 12h8M2.9 9.7v4.6M21.1 9.7v4.6"/>',
    o: '<path d="M12 2.3a6.9 6.9 0 0 0-6.9 6.9c0 5 6.9 12.6 6.9 12.6s6.9-7.6 6.9-12.6A6.9 6.9 0 0 0 12 2.3z"/><circle class="hole" cx="12" cy="9.2" r="2.6"/>'
  };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }
  // Someone's own words, in whichever direction their language runs.
  function own(tag, cls, text) {
    var n = el(tag, cls, text);
    n.dir = "auto";
    return n;
  }
  function svg(kind) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[kind] + "</svg>"; } // fixed markup, no link data
  function icon(kind) {
    var span = el("span", "kind");
    span.innerHTML = svg(kind);
    span.setAttribute("role", "img");
    span.setAttribute("aria-label", KINDS[kind]);
    return span;
  }
  // Round flags from one file holding all of them (../assets/flags.js), loaded on every open, so the
  // server never learns which countries a list covers. An unknown code gets the emoji in a circle.
  function flag(code, size) {
    var wrap = el("span", "flag");
    wrap.style.width = wrap.style.height = size + "px";
    var picture = root.AtlasedFlags && root.AtlasedFlags[code.toLowerCase()];
    if (picture) {
      var img = new Image();
      img.alt = countryName(code);
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(picture);
      wrap.appendChild(img);
    } else {
      wrap.textContent = String.fromCodePoint(0x1F1E6 + code.charCodeAt(0) - 65, 0x1F1E6 + code.charCodeAt(1) - 65);
      wrap.classList.add("emoji");
      wrap.style.fontSize = Math.round(size * 0.72) + "px";
    }
    return wrap;
  }

  // ---- Rendering --------------------------------------------------------------------------------

  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function list(names) {
    try { return new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(names); }
    catch (e) { return names.join(", "); }
  }
  // Each city has its own colour, as in the PDF guide: its icons, its buttons, its dots on the map. The
  // guide gives one city with many places the fifth.
  function colour(index, data) { return "c" + (data.towns.length === 1 && data.towns[0].places.length > 6 ? 4 : index % 8); }

  var rows = []; // every place's row, in the order shown

  function setButton(row, apple) {
    var link = mapLink(row.place, row.town, apple, ON_APPLE);
    row.go.href = link.url;
    row.go.setAttribute("aria-label", "Map: " + (row.name.textContent || KINDS[row.place.kind]) + ", in " + link.app);
  }

  // The number a place has on the map, on its icon in the list. 0 is none.
  function setBadge(row, number) {
    var badge = row.icon.querySelector(".badge");
    if (!number) { if (badge) badge.remove(); return; }
    if (!badge) badge = row.icon.appendChild(el("b", "badge"));
    badge.textContent = String(number);
  }

  function placeRow(place, town, index) {
    var li = el("li", "place");
    var row = { place: place, town: town, index: index, icon: icon(place.kind) };
    li.appendChild(row.icon);
    var top = el("div", "top"), title = el("div", "title");
    row.name = own("p", "name", place.name || KINDS[place.kind]);
    if (place.id) row.name.classList.add("unnamed");
    row.address = own("p", "address");
    row.address.hidden = true;
    title.appendChild(row.name);
    title.appendChild(row.address);
    top.appendChild(title);
    row.go = el("a", "go", "Map");
    row.go.rel = "noopener noreferrer";
    if (NEW_TAB) row.go.target = "_blank";
    top.appendChild(row.go);
    var body = el("div", "body");
    body.appendChild(top);
    if (place.note) body.appendChild(own("p", "note", place.note));
    li.appendChild(body);
    setButton(row, null);
    rows.push(row);
    return li;
  }

  // As large as fits: "Japan" fills the card, "Liechtenstein" still stays on one line.
  function fitTitle(h1, text, most) {
    var longest = text.split(/[\s-]+/).reduce(function (most, word) {
      var wide = Array.from(word).reduce(function (sum, ch) { return sum + (ch.codePointAt(0) > 0x2e7f ? 1.8 : 1); }, 0);
      return Math.max(most, wide);
    }, 1);
    var size = Math.min(most, text.length > 22 ? 46 : most);
    h1.style.fontSize = "max(30px, min(" + size + "px, calc((100vw - 48px) / " + (longest * 0.6).toFixed(2) + ")))";
  }

  function hero(data) {
    var box = document.getElementById("hero"), towns = data.towns, places = 0, countries = [], names = [];
    towns.forEach(function (t) {
      places += t.places.length;
      if (t.cc && countries.indexOf(t.cc) < 0) countries.push(t.cc);
      if (t.name && names.indexOf(t.name + "|" + t.cc) < 0) names.push(t.name + "|" + t.cc);
    });
    var one = towns.length === 1 && towns[0].name;
    var title = one || (countries.length === 1 ? countryName(countries[0]) : "Places a friend loved");
    var sum = plural(places, "place", "places");
    if (countries.length > 1) sum += countries.length > 4 ? " in " + countries.length + " countries" : " · " + list(countries.map(countryName));
    else if (one) sum += countries.length ? " · " + countryName(countries[0]) : "";
    else if (names.length > 1) sum += " in " + names.length + " cities";
    if (countries.length) {
      var flags = el("div", "flags");
      countries.slice(0, 10).forEach(function (c) { flags.appendChild(flag(c, 30)); });
      box.appendChild(flags);
    }
    if (countries.length === 1 || one) box.appendChild(el("p", "eyebrow", "Places a friend loved"));
    var h1 = own("h1", "", title);
    fitTitle(h1, title, countries.length === 1 || one ? 78 : 54);
    box.appendChild(h1);
    box.appendChild(el("p", "sum", sum));
    document.title = title + " · Atlased";
    return countries.length;
  }

  var goingTo = null; // the city the page is scrolling to
  function goTo(section) {
    var still = root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
    goingTo = section;
    clearTimeout(goTo.timer);
    goTo.timer = setTimeout(function () { goingTo = null; }, 1000);
    section.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  }
  ["pointerdown", "wheel"].forEach(function (touch) {
    root.addEventListener(touch, function () { goingTo = null; }, { capture: true, passive: true });
  });

  // Under the map, each city beside its colour. A tap goes to its places.
  function legend(data, sections) {
    var nav = document.getElementById("towns");
    if (data.towns.length < 2 || data.towns.length > 12) return;
    data.towns.forEach(function (t, i) {
      var b = el("button", colour(i, data));
      b.type = "button";
      b.appendChild(own("span", "", t.name || countryName(t.cc) || "Places"));
      b.addEventListener("click", function () {
        goTo(sections[i]);
        sections[i].focus({ preventScroll: true });
      });
      nav.appendChild(b);
    });
    nav.hidden = false;
  }

  function render(data) {
    var box = document.getElementById("list"), several = hero(data) > 1, sections = [];
    data.towns.forEach(function (t, i) {
      var section = el("section", "town " + colour(i, data));
      section.tabIndex = -1;
      if (data.towns.length > 1) {
        // Left to right whatever the city's script, so the country always comes after it.
        var h2 = el("h2");
        h2.appendChild(own("span", "", t.name || countryName(t.cc) || "Places"));
        if (several && t.name && t.cc) h2.appendChild(el("span", "country", ", " + countryName(t.cc)));
        section.appendChild(h2);
      }
      var ul = el("ul", "places");
      ul.setAttribute("role", "list");
      t.places.forEach(function (p) { ul.appendChild(placeRow(p, t, i)); });
      section.appendChild(ul);
      sections.push(section);
      box.appendChild(section);
    });
    legend(data, sections);
  }

  // Makes a change to the rows or the map without moving the first Map button on the screen: the page
  // scrolls by as much as the change pushed it. Safari does not do this by itself, and where the browser
  // does, the page's style turns it off (overflow-anchor), so it is never done twice. At the very top
  // the cover stays where it is; there the room each row keeps for its address does the work.
  function steady(change) {
    var held = null, was = 0;
    if (root.scrollY > 0 && !goingTo) {
      rows.some(function (r) {
        var top = r.go.getBoundingClientRect().top;
        if (top < 0) return false;
        if (top < root.innerHeight) { held = r.go; was = top; }
        return true;
      });
    }
    try { change(); } finally {
      if (goingTo) goTo(goingTo); // the city has moved, so the page sets out for it again
      else if (held) {
        var by = held.getBoundingClientRect().top - was;
        if (by) root.scrollBy(0, by);
      }
    }
  }

  // Apple's names and addresses into the rows, and the places on an Apple map above them. They are
  // shown only once the Apple map is up beside them, and they leave with it.
  var asked = 0;
  function askApple(data) {
    var box = document.getElementById("map"), source = document.getElementById("source");
    var mine = rows.filter(function (r) { return r.place.id; }), run = ++asked;
    // One city with a few places has numbers, the same on the map and in the list.
    var numbered = data.towns.length === 1 && mine.length <= 12;
    var found = Object.create(null), round = 0, asking = false, again = false, timer = null;

    // No token, no answer, a refused token or no network: each Apple place keeps its kind, in gray,
    // and its Map button. There is no map, and nothing is said about it.
    function without() {
      round++;
      clearTimeout(timer);
      asking = again = false;
      appleBroke = null;
      found = Object.create(null);
      steady(function () {
        dropMap();
        source.hidden = true;
        mine.forEach(function (r) {
          r.point = null;
          r.name.textContent = KINDS[r.place.kind];
          r.name.classList.add("unnamed");
          r.address.textContent = "";
          r.address.hidden = true;
          setBadge(r, 0);
          setButton(r, null);
        });
      });
    }

    // Everything Apple has said so far. The numbers follow the list, so a late place moves the ones
    // after it on by one, in the list and on the map together.
    function show(mk) {
      var points = [], fresh = [];
      mine.forEach(function (r) {
        var hit = found[r.place.id];
        if (!hit) return;
        if (!r.point) {
          r.point = { row: r, name: words(String(hit.name), 200), address: shortAddress(hit, r.town), at: hit.coordinate,
            kind: r.place.kind, colour: colour(r.index, data) };
          fresh.push(r.point);
        }
        points.push(r.point);
        r.point.number = numbered ? points.length : 0;
      });
      if (!fresh.length) return;
      steady(function () {
        box.hidden = false;
        showMap(mk, box, points, fresh);
        source.hidden = false;
        fresh.forEach(function (p) {
          var r = p.row;
          r.name.textContent = p.name;
          r.name.classList.remove("unnamed");
          if (p.address && plain(p.address) !== plain(p.name)) {
            r.address.textContent = p.address;
            r.address.hidden = false;
          }
          setButton(r, p);
        });
        points.forEach(function (p) { setBadge(p.row, p.number); });
      });
    }

    // Asks for every place that has no answer yet.
    function ask() {
      if (run !== asked) return;
      if (asking) { again = true; return; }
      var ids = [], turn;
      mine.forEach(function (r) { if (!found[r.place.id] && ids.indexOf(r.place.id) < 0) ids.push(r.place.id); });
      if (!ids.length) return;
      turn = ++round;
      function live() { return run === asked && turn === round; }
      function drop() { if (live()) lost(); }
      asking = true;
      appleBroke = broke;
      mapKit().then(function (mk) {
        if (!live()) return;
        // A place Apple is slow with, or never answers for, does not hold back the others.
        function showSoon(wait) {
          timer = setTimeout(function () {
            timer = null;
            if (live()) try { show(mk); } catch (e) { drop(); }
          }, wait);
        }
        showSoon(APPLE_FIRST);
        return lookUp(mk, ids, function (id, place) {
          if (!live()) return;
          found[id] = place;
          if (!timer) showSoon(250); // late ones that come together are shown together
        }).then(function () {
          if (!live()) return;
          clearTimeout(timer);
          timer = null;
          show(mk);
          if (!shownMap) throw new Error("Apple found none of the places");
          asking = false;
          if (again) { again = false; ask(); }
        });
      }).catch(drop);
    }

    // Without Apple, unless the network came back while the page was still asking.
    function lost() {
      var back = again;
      without();
      if (back) ask();
    }

    // MapKit JS renews its key now and then, and says so when it can't. A lost network takes nothing
    // away from what is already here. A refusal does: Apple's names stay only while Apple allows it.
    function broke(status) {
      var refused = status === "Unauthorized" || status === "Too Many Requests";
      if (run !== asked || (!refused && Object.keys(found).length)) return;
      if (!refused) { lost(); return; }
      askAgain = null;
      without();
    }

    if (!MAPKIT_TOKEN || !mine.length) { without(); return; }
    box.hidden = false; // its place is kept from the start, so the list does not jump when the map comes
    askAgain = ask;     // when the network is back
    ask();
  }

  function showError(kind) {
    var box = document.getElementById("hero"), said = {
      empty: ["This link has no places in it", "Ask your friend to share it again from Atlased."],
      newer: ["This page can’t open this link yet", "Try again later."],
      long: ["This link is too long", "Ask your friend to share fewer places in one link."],
      broken: ["This link is incomplete", "Part of it may have been cut off when it was copied. Ask your friend to send it again."]
    }[kind];
    box.classList.add("error");
    box.appendChild(el("h1", "", said[0]));
    box.appendChild(el("p", "sum", said[1]));
    document.title = said[0] + " · Atlased";
  }

  var opens = 0;
  function start() {
    var box = document.getElementById("hero"), towns = document.getElementById("towns"), open = ++opens;
    function clear() {
      document.getElementById("list").textContent = "";
      box.textContent = ""; box.classList.remove("error");
      towns.textContent = ""; towns.hidden = true;
      asked++; appleBroke = askAgain = goingTo = null; dropMap(); rows = [];
      document.getElementById("source").hidden = true;
    }
    clear();
    readLink(location.hash).then(function (data) {
      if (open !== opens) return; // a newer link was opened meanwhile
      if (!data.towns.length) throw new LinkError("empty");
      render(data);
      askApple(data);
    }).catch(function (e) {
      if (open !== opens) return;
      clear();
      showError(e instanceof LinkError ? e.kind : "broken");
    }).then(function () { document.documentElement.classList.add("ready"); });
  }

  window.addEventListener("hashchange", start);
  start();
})(typeof window !== "undefined" ? window : globalThis);
