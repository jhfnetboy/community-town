// Static server for ../dist with "Access-Control-Allow-Origin: *" (stands in for a community's Cloudflare Pages host).
// Usage: node tools/serve.mjs <port>   (binds 127.0.0.1 only)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const ROOT = new URL("../dist/", import.meta.url).pathname;
const PORT = Number(process.argv[2] || 8941);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json", ".tmj": "application/json", ".png": "image/png", ".txt": "text/plain" };
http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const p = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname)));
    const head = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
    if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404, head); res.end("not found"); console.log(404, u.pathname); return; }
    res.writeHead(200, { ...head, "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" });
    fs.createReadStream(p).pipe(res);
    console.log(200, u.pathname, req.headers.origin || "-");
}).listen(PORT, "127.0.0.1", () => console.log("serving", ROOT, "on", PORT));
