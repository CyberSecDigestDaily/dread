// A stand-in for TMDB's API and image server (and GitHub's keys, and a push service), for the tests. Run: node tests/tmdb-mock.mjs [port]
// Then start wrangler dev with --var TEST_CC:1 (lets tests say which country they're in) --var TMDB_KEY:eyJtest --var TMDB_API:http://localhost:<port>/3 --var TMDB_IMG:http://localhost:<port>/t/p/
import {createServer} from "node:http";

const PORT = Number(process.argv[2] || 8790);
const FILMS = {
  501: {id: 501, title: "Starfish", original_title: "Starfish", release_date: "2018-03-10", original_language: "en", runtime: 99,
    overview: "Grieving the death of her best friend, Aubrey retreats to her friend's apartment, only to find the world outside has ended and a mysterious signal is broadcasting.",
    poster_path: "/abcdefStarfish.jpg", genres: [{id: 27, name: "Horror"}, {id: 878, name: "Science Fiction"}],
    production_countries: [{iso_3166_1: "US"}], external_ids: {imdb_id: "tt5700182"},
    credits: {crew: [{job: "Director", name: "A.T. White"}, {job: "Writer", name: "Someone"}]},
    release_dates: {results: [{iso_3166_1: "GB", release_dates: [{certification: "15"}]}]},
    keywords: {keywords: [{name: "grief"}, {name: "monster"}]},
    "watch/providers": {results: {GB: {flatrate: [{provider_name: "Arrow Video Amazon Channel"}, {provider_name: "Shudder"}], ads: [{provider_name: "Tubi TV"}]}}}},
  777: {id: 777, title: "Obscure Midnight Tape", original_title: "Cinta de Medianoche", release_date: "2024-10-31", original_language: "es", runtime: 84,
    overview: "A cursed VHS tape found in an abandoned video shop starts recording the people who watch it. Gruesome and brutal.",
    poster_path: "/zzzzzzMidnight.jpg", genres: [{id: 27, name: "Horror"}], production_countries: [{iso_3166_1: "ES"}],
    external_ids: {imdb_id: "tt99999901"}, credits: {crew: [{job: "Director", name: "Ana Prueba"}]},
    release_dates: {results: [{iso_3166_1: "GB", release_dates: [{certification: "18"}]}]}, keywords: {keywords: [{name: "found footage"}]},
    "watch/providers": {results: {GB: {flatrate: [{provider_name: "Netflix"}]}}}},
  888: {id: 888, title: "Paddington", original_title: "Paddington", release_date: "2014-11-28", original_language: "en", runtime: 95,
    overview: "A young bear travels to London.", poster_path: "/pppppppBear.jpg", genres: [{id: 10751, name: "Family"}],
    production_countries: [{iso_3166_1: "GB"}], external_ids: {imdb_id: "tt1109624"}, credits: {crew: [{job: "Director", name: "Paul King"}]},
    release_dates: {results: [{iso_3166_1: "GB", release_dates: [{certification: "PG"}]}]}, keywords: {keywords: []}, "watch/providers": {results: {}}},
  // In the pool already, for the public film pages, which look films up by IMDb id.
  42679: {id: 42679, title: "Lake Mungo", original_title: "Lake Mungo", release_date: "2009-03-18", original_language: "en", runtime: 87,
    overview: "A family <unravels> after a drowning.", poster_path: "/lllllllMungo.jpg", genres: [{id: 27, name: "Horror"}],
    production_countries: [{iso_3166_1: "AU"}], external_ids: {imdb_id: "tt0816556"}, credits: {crew: [{job: "Director", name: "Joel Anderson"}]},
    release_dates: {results: []}, keywords: {keywords: []},
    "watch/providers": {results: {GB: {flatrate: [{provider_name: "Shudder"}, {provider_name: "Now TV Cinema"}, {provider_name: "Now TV"}], ads: [{provider_name: "Tubi TV"}],
      rent: [{provider_name: "Apple TV Store"}, {provider_name: "Amazon Video"}], buy: [{provider_name: "Amazon Video"}]},
      US: {flatrate: [{provider_name: "Shudder Amazon Channel"}, {provider_name: "Shudder"}, {provider_name: "AMC+ Roku Premium Channel"}, {provider_name: "JustWatch TV Plus"}],
        ads: [{provider_name: "The Roku Channel"}, {provider_name: "Tubi TV"}], rent: [{provider_name: "Fandango At Home"}], buy: [{provider_name: "Apple TV Store"}]}}}},
  // Fresh out of cinemas (four months ago): on HBO Max, its Amazon channel and NOW Cinema, and filed under NOW too.
  910: {id: 910, title: "The Vanishing Class", original_title: "The Vanishing Class", original_language: "en", runtime: 128,
    release_date: new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10),
    overview: "Every child in one class runs into the night at the same minute.", poster_path: "/vvvvvvClass.jpg", genres: [{id: 27, name: "Horror"}],
    production_countries: [{iso_3166_1: "US"}], external_ids: {imdb_id: "tt99999910"}, credits: {crew: [{job: "Director", name: "Zed Test"}]},
    release_dates: {results: [{iso_3166_1: "GB", release_dates: [{certification: "18"}]}]}, keywords: {keywords: []},
    "watch/providers": {results: {GB: {flatrate: [{provider_name: "HBO Max"}, {provider_name: "HBO Max Amazon Channel"}, {provider_name: "Now TV Cinema"}, {provider_name: "Now TV"}]}}}},
  // Years old: in every HBO Max plan, and on NOW Entertainment.
  911: {id: 911, title: "Old Doctor Dream", original_title: "Old Doctor Dream", release_date: "2019-10-30", original_language: "en", runtime: 152,
    overview: "A grown-up boy with a gift faces a cult that feeds on it.", poster_path: "/oooooooDream.jpg", genres: [{id: 27, name: "Horror"}],
    production_countries: [{iso_3166_1: "US"}], external_ids: {imdb_id: "tt99999911"}, credits: {crew: [{job: "Director", name: "Mike Test"}]},
    release_dates: {results: [{iso_3166_1: "GB", release_dates: [{certification: "15"}]}]}, keywords: {keywords: []},
    "watch/providers": {results: {GB: {flatrate: [{provider_name: "HBO Max"}, {provider_name: "Now TV"}]}}}}
};
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
let calls = 0, jwks = [];
const pushed = [];
createServer((req, res) => {
  calls++;
  const url = new URL(req.url, "http://x");
  const send = (code, body, type = "application/json") => { res.writeHead(code, {"Content-Type": type}); res.end(type === "application/json" ? JSON.stringify(body) : body); };
  if (url.pathname === "/calls") return send(200, {calls});
  // Stands in for GitHub's list of signing keys: the tests put their own public key here, then sign tokens with it.
  if (url.pathname === "/jwks") {
    if (req.method !== "PUT") return send(200, {keys: jwks});
    let body = "";
    req.on("data", d => { body += d; }).on("end", () => { jwks = JSON.parse(body); send(200, {}); });
    return;
  }
  // Stands in for a browser's push service: keeps what it's sent, for the tests to decrypt.
  if (url.pathname.startsWith("/push/")) {
    if (req.method === "GET") return send(200, pushed.filter(p => p.to === url.pathname));
    const parts = [];
    req.on("data", d => parts.push(d)).on("end", () => {
      if (url.pathname === "/push/gone") return send(410, {});
      pushed.push({to: url.pathname, headers: req.headers, body: Buffer.concat(parts).toString("base64")});
      send(201, {});
    });
    return;
  }
  if (url.pathname.startsWith("/t/p/")) {
    if (!/^\/t\/p\/w(92|154|185|342|500)\/[A-Za-z0-9_-]+\.jpg$/.test(url.pathname)) return send(404, {});
    return send(200, PNG, "image/jpeg");
  }
  const auth = req.headers.authorization || "";
  if (auth !== "Bearer eyJtest" && url.searchParams.get("api_key") !== "v3test") return send(401, {status_message: "Invalid API key"});
  if (url.pathname === "/3/watch/providers/movie") return send(200, {results: [{provider_id: 8, provider_name: "Netflix"}, {provider_id: 99, provider_name: "Shudder"}]});
  if (url.pathname === "/3/discover/movie") {
    const want = (url.searchParams.get("with_genres") || "").split(",").filter(Boolean).map(Number), p = url.searchParams.get("with_watch_providers");
    const results = Object.values(FILMS).filter(f => want.every(g => f.genres.some(x => x.id === g)) && (!p || (p.split("|").includes("8") && f.id === 777)))
      .map(f => ({id: f.id, title: f.title, original_title: f.original_title, release_date: f.release_date, original_language: f.original_language,
        overview: f.overview, poster_path: f.poster_path, genre_ids: f.genres.map(g => g.id), vote_average: 6.4, vote_count: 50}));
    return send(200, {page: 1, total_pages: 1, total_results: results.length, results});
  }
  if (url.pathname === "/3/search/movie") {
    const q = (url.searchParams.get("query") || "").toLowerCase();
    const results = Object.values(FILMS).filter(f => f.title.toLowerCase().includes(q) || f.original_title.toLowerCase().includes(q))
      .map(f => ({id: f.id, title: f.title, original_title: f.original_title, release_date: f.release_date, original_language: f.original_language,
        overview: f.overview, poster_path: f.poster_path, genre_ids: f.genres.map(g => g.id)}));
    return send(200, {page: 1, results});
  }
  const im = /^\/3\/movie\/(tt\d+)$/.exec(url.pathname);
  if (im) { const f = Object.values(FILMS).find(x => x.external_ids.imdb_id === im[1]); return f ? send(200, f) : send(404, {status_message: "not found"}); }
  const m = /^\/3\/movie\/(\d+)$/.exec(url.pathname);
  if (m) return FILMS[m[1]] ? send(200, FILMS[m[1]]) : send(404, {status_message: "not found"});
  send(404, {});
}).listen(PORT, () => console.log("TMDB mock on " + PORT));
