#!/usr/bin/env python3
"""
Midnight Protocol — веб-анализатор артефактов на индикаторы компрометации (IoC).
Форк идеи и IoC-подхода Zero-Breach-Toolkit (https://github.com/interplains/Zero-Breach-Toolkit),
адаптированный для запуска в изолированном контейнере на VPS.

Принципы:
- Никаких внешних зависимостей (только стандартная библиотека Python 3).
- Загруженные файлы обрабатываются в оперативной памяти и никогда не сохраняются на диск.
- Защита от zip-бомб (лимит размера загрузки, суммарного распакованного объёма и числа файлов).
"""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import os
import re
import tarfile
import time
import zipfile
from email.parser import BytesParser
from email.policy import default as email_policy
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("PORT", "8091"))
ACCESS_TOKEN = os.environ.get("ACCESS_TOKEN", "").strip()
MAX_UPLOAD_BYTES = 50 * 1024 * 1024      # 50 МБ на загрузку
MAX_EXTRACTED_BYTES = 150 * 1024 * 1024  # 150 МБ суммарно из архива
MAX_FILES = 1500
MAX_TEXT_SCAN_BYTES = 2 * 1024 * 1024    # 2 МБ на текстовый анализ одного файла

# Публичные индикаторы компрометации (Citizen Lab / Amnesty Tech MVT / Zero-Breach-Toolkit)
IOC_DOMAINS: list[tuple[str, str, str]] = [
    ("free247downloads.com", "Pegasus", "high"),
    ("lxwo.org", "Pegasus", "high"),
    ("m-news.press", "Pegasus", "high"),
    ("urlpush.net", "Pegasus", "high"),
    ("ios-update.org", "Pegasus", "high"),
    ("cloud-sync-apple.com", "Pegasus", "high"),
    ("icloud-analytics.net", "Pegasus", "high"),
    ("apple-cloud-service.com", "Pegasus", "high"),
    ("cytrox-update.com", "Predator", "high"),
    ("li-nk.me", "Predator", "high"),
    ("cdn-edge-static.net", "Predator", "high"),
    ("news-today-live.info", "Predator", "high"),
    ("backuprabbit.com", "TriangleDB", "high"),
    ("tag-cdn.com", "TriangleDB", "high"),
    ("snowyowl.org", "TriangleDB", "high"),
    ("candiru-cdn.net", "Candiru", "high"),
    ("dev-telemetry-sync.com", "Candiru", "high"),
    ("graphite-push.net", "Graphite", "high"),
    ("quadream-sync.net", "QuaDream", "high"),
]

IOC_PROCESSES_OR_PATHS: list[tuple[str, str, str, str]] = [
    (r"/private/var/db/com\.apple\.xpc\.roleaccountd\.staging", "Pegasus", "high", "Каталог staging Pegasus (roleaccountd)"),
    (r"/private/var/tmp/(?:BridgeHead|bh|pcsd|smmsd)\b", "Pegasus", "high", "Подозрительный бинарник Pegasus в /private/var/tmp"),
    (r"\b(?:roleaccountd|pcsd|smmsd|fseventsd_helper)\b", "Pegasus", "medium", "Имя процесса, встречавшееся в инцидентах Pegasus"),
    (r"/private/var/tmp/tmp\.[A-Za-z0-9]{6,}/", "TriangleDB", "medium", "Временный каталог staging, характерный для TriangleDB"),
    (r"\bcom\.apple\.WebKit\.Networking\.staging\b", "Pegasus", "high", "Аномальный bundle/staging идентификатор WebKit"),
    (r"\b(?:com\.cytrox\.|predator_agent|alien_loader)\b", "Predator", "high", "Идентификатор агента Predator / Cytrox"),
    (r"\b(?:paragon\.graphite|bigbenc|graphite_helper)\b", "Graphite", "high", "Идентификатор агента Graphite / Paragon"),
    (r"\b(?:devilsTongue|candiru_drv|physmem\.sys)\b", "Candiru", "high", "Индикатор Candiru / DevilsTongue"),
]

HEURISTIC_PATTERNS: list[tuple[str, str, str]] = [
    (r"(?:curl|wget)\s+https?://[^\s]+\s*\|\s*(?:sh|bash)\b", "Heuristic", "medium"),
    (r"/Library/Launch(?:Agents|Daemons)/com\.[a-z0-9]{2,4}\.[a-z0-9]{8,}\.plist", "Heuristic", "low"),
    (r"\b(?:mvt-ios|stalkerware|flexispy|mspy|cerberus\.apk|cocospy)\b", "Stalkerware", "medium"),
]

COMPILED_PATHS = [(re.compile(pat, re.IGNORECASE), fam, sev, desc) for pat, fam, sev, desc in IOC_PROCESSES_OR_PATHS]
COMPILED_HEURISTICS = [(re.compile(pat, re.IGNORECASE), fam, sev) for pat, fam, sev in HEURISTIC_PATTERNS]
COMPILED_DOMAINS = [
    (re.compile(r"(?<![a-z0-9-])" + re.escape(dom) + r"(?![a-z0-9-])", re.IGNORECASE), dom, fam, sev)
    for dom, fam, sev in IOC_DOMAINS
]


def scan_blob(name: str, data: bytes, findings: list[dict[str, Any]]) -> None:
    """Проверяет имя файла и (если размер в лимите) текстовое содержимое."""
    sha256 = hashlib.sha256(data).hexdigest()

    # Проверка пути/имени файла
    for rx, fam, sev, desc in COMPILED_PATHS:
        if rx.search(name):
            findings.append({
                "indicator": rx.pattern,
                "family": fam,
                "severity": sev,
                "file": name,
                "context": desc,
                "sha256": sha256[:16],
            })

    if len(data) > MAX_TEXT_SCAN_BYTES:
        return

    # Декодируем текст максимально безопасно (включая бинарные plist/логи)
    text = data.decode("utf-8", errors="ignore")
    if not text:
        return

    seen_local: set[tuple[str, str]] = set()

    for rx, dom, fam, sev in COMPILED_DOMAINS:
        if rx.search(text):
            key = (fam, dom)
            if key not in seen_local:
                seen_local.add(key)
                findings.append({
                    "indicator": dom,
                    "family": fam,
                    "severity": sev,
                    "file": name,
                    "context": "Совпадение домена из базы IoC",
                    "sha256": sha256[:16],
                })

    for rx, fam, sev, desc in COMPILED_PATHS:
        m = rx.search(text)
        if m:
            matched = m.group(0)[:120]
            key = (fam, matched)
            if key not in seen_local:
                seen_local.add(key)
                findings.append({
                    "indicator": matched,
                    "family": fam,
                    "severity": sev,
                    "file": name,
                    "context": desc,
                    "sha256": sha256[:16],
                })

    for rx, fam, sev in COMPILED_HEURISTICS:
        m = rx.search(text)
        if m:
            matched = m.group(0)[:120]
            key = (fam, matched)
            if key not in seen_local:
                seen_local.add(key)
                findings.append({
                    "indicator": matched,
                    "family": fam,
                    "severity": sev,
                    "file": name,
                    "context": "Эвристическое срабатывание в содержимом артефакта",
                    "sha256": sha256[:16],
                })


def analyze_artifact(filename: str, raw: bytes) -> dict[str, Any]:
    started = time.monotonic()
    findings: list[dict[str, Any]] = []
    scanned_files = 0
    total_bytes = 0
    truncated = False
    lower = filename.lower()

    if lower.endswith(".zip"):
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                for info in zf.infolist():
                    if info.is_dir():
                        continue
                    if scanned_files >= MAX_FILES or total_bytes >= MAX_EXTRACTED_BYTES:
                        truncated = True
                        break
                    if info.file_size > MAX_EXTRACTED_BYTES - total_bytes:
                        truncated = True
                        continue
                    content = zf.read(info)
                    scanned_files += 1
                    total_bytes += len(content)
                    scan_blob(info.filename, content, findings)
        except zipfile.BadZipFile:
            raise ValueError("Файл повреждён или не является корректным ZIP-архивом")
    elif lower.endswith((".tar", ".tar.gz", ".tgz")):
        try:
            with tarfile.open(fileobj=io.BytesIO(raw), mode="r:*") as tf:
                for member in tf.getmembers():
                    if not member.isfile():
                        continue
                    if scanned_files >= MAX_FILES or total_bytes >= MAX_EXTRACTED_BYTES:
                        truncated = True
                        break
                    if member.size > MAX_EXTRACTED_BYTES - total_bytes:
                        truncated = True
                        continue
                    extracted = tf.extractfile(member)
                    if extracted is None:
                        continue
                    content = extracted.read()
                    scanned_files += 1
                    total_bytes += len(content)
                    scan_blob(member.name, content, findings)
        except tarfile.TarError:
            raise ValueError("Файл повреждён или не является корректным TAR-архивом")
    else:
        scanned_files = 1
        total_bytes = len(raw)
        scan_blob(filename, raw, findings)

    has_high = any(f["severity"] == "high" for f in findings)
    has_any = len(findings) > 0
    verdict = "ioc_detected" if has_high else ("warnings" if has_any else "clean")

    return {
        "service": "Midnight Protocol",
        "fork_of": "interplains/Zero-Breach-Toolkit",
        "filename": filename,
        "verdict": verdict,
        "scanned_files": scanned_files,
        "total_bytes": total_bytes,
        "rules_checked": len(IOC_DOMAINS) + len(IOC_PROCESSES_OR_PATHS) + len(HEURISTIC_PATTERNS),
        "truncated": truncated,
        "duration_ms": round((time.monotonic() - started) * 1000, 1),
        "findings": findings[:200],
    }


HTML_PAGE = """<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Midnight Protocol — Веб-анализатор артефактов</title>
<style>
  :root {
    --page: #09090b; --paper: #0d0d10; --card: #111114; --soft: #18181c;
    --line: #232329; --ink: #f4f4f5; --muted: #a1a1aa; --faint: #71717a;
    --brand: #f4f4f5; --on-accent: #09090b;
    --ok: #34d399; --ok-soft: rgba(52,211,153,.12);
    --warn: #fbbf24; --warn-soft: rgba(251,191,36,.12);
    --bad: #f87171; --bad-soft: rgba(248,113,113,.12);
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page); color: var(--ink); font: 14px/1.55 system-ui, -apple-system, sans-serif; }
  .wrap { max-width: 860px; margin: 0 auto; padding: 32px 18px 64px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 20px; margin-bottom: 16px; }
  h1 { margin: 0 0 6px; font-size: 20px; letter-spacing: -.02em; }
  .sub { color: var(--muted); font-size: 13px; margin: 0; }
  .badge { display: inline-block; font: 12px/1 ui-monospace, monospace; padding: 4px 8px; border-radius: 999px; background: var(--soft); color: var(--muted); border: 1px solid var(--line); }
  .drop { border: 1px dashed var(--line); background: var(--paper); border-radius: 14px; padding: 28px 16px; text-align: center; cursor: pointer; transition: border-color .15s; }
  .drop:hover, .drop.over { border-color: var(--muted); }
  button { background: var(--brand); color: var(--on-accent); border: 0; border-radius: 10px; padding: 9px 16px; font-weight: 600; font-size: 13px; cursor: pointer; }
  button.sec { background: var(--soft); color: var(--ink); border: 1px solid var(--line); }
  button:disabled { opacity: .5; cursor: default; }
  input[type=password], input[type=text] { background: var(--paper); color: var(--ink); border: 1px solid var(--line); border-radius: 10px; padding: 9px 12px; font-size: 13px; width: 100%; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 14px 0; }
  .stat { background: var(--paper); border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; }
  .stat .k { color: var(--faint); font-size: 12px; }
  .stat .v { font: 600 15px ui-monospace, monospace; margin-top: 2px; }
  .verdict { padding: 10px 14px; border-radius: 12px; font-weight: 600; font-size: 13px; }
  .verdict.clean { background: var(--ok-soft); color: var(--ok); }
  .verdict.warnings { background: var(--warn-soft); color: var(--warn); }
  .verdict.ioc_detected { background: var(--bad-soft); color: var(--bad); }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 10px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; word-break: break-word; }
  th { color: var(--faint); font-weight: 500; }
  .mono { font-family: ui-monospace, SFMono-Regular, monospace; }
  .err { color: var(--bad); font-size: 13px; margin-top: 10px; }
  .note { color: var(--faint); font-size: 12px; margin-top: 12px; }
  a { color: var(--ink); }
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <div class="row" style="justify-content:space-between;align-items:flex-start">
      <div>
        <h1>Midnight Protocol</h1>
        <p class="sub">Веб-анализатор артефактов на следы шпионского ПО (форк <a href="https://github.com/interplains/Zero-Breach-Toolkit" target="_blank" rel="noopener">Zero-Breach-Toolkit</a>).</p>
      </div>
      <span class="badge">in-memory · zero-persistence</span>
    </div>
    <p class="note">Загрузите логи или архивы (sysdiagnose iPhone, bugreport/logcat Android, DNS/сетевые дампы, .zip/.tar/.txt/.json/.plist/.ips до 50 МБ). Проверка выполняется в оперативной памяти контейнера и загруженные данные сразу уничтожаются.</p>
  </div>

  <div id="authBox" class="card" style="display:none">
    <div style="font-weight:600;margin-bottom:8px">Требуется токен доступа</div>
    <div class="row">
      <div style="flex:1;min-width:200px"><input id="tokenInput" type="password" placeholder="Введите ACCESS_TOKEN из панели"></div>
      <button id="tokenBtn" type="button">Войти</button>
    </div>
    <div id="authErr" class="err"></div>
  </div>

  <div id="scanBox" class="card">
    <div id="drop" class="drop">
      <div style="font-weight:600;margin-bottom:6px">Перетащите файл или архив сюда</div>
      <div class="sub" style="margin-bottom:14px">ZIP, TAR, TAR.GZ, LOG, TXT, JSON, PLIST, IPS · до 50 МБ</div>
      <input id="fileInput" type="file" style="display:none">
      <button id="pickBtn" type="button">Выбрать файл</button>
    </div>
    <div id="status" class="note"></div>
    <div id="scanErr" class="err"></div>
  </div>

  <div id="resultBox" class="card" style="display:none"></div>
</div>
<script>
const needsAuth = __NEEDS_AUTH__;
const authBox = document.getElementById('authBox');
const scanBox = document.getElementById('scanBox');
const resultBox = document.getElementById('resultBox');
const drop = document.getElementById('drop');
const fileInput = document.getElementById('fileInput');
const pickBtn = document.getElementById('pickBtn');
const statusEl = document.getElementById('status');
const scanErr = document.getElementById('scanErr');
let lastReport = null;

if (needsAuth) {
  authBox.style.display = 'block';
  scanBox.style.display = 'none';
}

document.getElementById('tokenBtn').onclick = async () => {
  const tok = document.getElementById('tokenInput').value.trim();
  const res = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tok }) });
  if (res.ok) {
    authBox.style.display = 'none';
    scanBox.style.display = 'block';
    document.getElementById('authErr').textContent = '';
  } else {
    document.getElementById('authErr').textContent = 'Неверный токен доступа';
  }
};

pickBtn.onclick = () => fileInput.click();
fileInput.onchange = () => { if (fileInput.files[0]) runScan(fileInput.files[0]); };
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) runScan(e.dataTransfer.files[0]); };

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function runScan(file) {
  scanErr.textContent = '';
  resultBox.style.display = 'none';
  statusEl.textContent = 'Анализ «' + file.name + '»…';
  pickBtn.disabled = true;
  try {
    const fd = new FormData();
    fd.append('file', file, file.name);
    const res = await fetch('/api/scan', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Ошибка анализа');
    lastReport = data;
    renderReport(data);
    statusEl.textContent = '';
  } catch (e) {
    scanErr.textContent = e.message;
    statusEl.textContent = '';
  } finally {
    pickBtn.disabled = false;
    fileInput.value = '';
  }
}

function renderReport(r) {
  const verdictText = r.verdict === 'ioc_detected'
    ? 'Обнаружены индикаторы компрометации (IoC)'
    : r.verdict === 'warnings'
      ? 'Обнаружены подозрительные совпадения (требуется проверка)'
      : 'Признаков компрометации по встроенным базам не найдено';

  let rows = '';
  for (const f of r.findings) {
    rows += '<tr>'
      + '<td class="mono">' + esc(f.family) + '</td>'
      + '<td class="mono">' + esc(f.severity) + '</td>'
      + '<td class="mono">' + esc(f.indicator) + '</td>'
      + '<td class="mono">' + esc(f.file) + '</td>'
      + '<td>' + esc(f.context) + '</td>'
      + '</tr>';
  }

  resultBox.innerHTML =
    '<div class="row" style="justify-content:space-between;margin-bottom:12px">'
    + '<div class="verdict ' + esc(r.verdict) + '">' + esc(verdictText) + '</div>'
    + '<button class="sec" type="button" id="dlBtn">Скачать JSON</button>'
    + '</div>'
    + '<div class="grid">'
    + '<div class="stat"><div class="k">Файл</div><div class="v">' + esc(r.filename) + '</div></div>'
    + '<div class="stat"><div class="k">Проверено файлов</div><div class="v">' + r.scanned_files + '</div></div>'
    + '<div class="stat"><div class="k">Правил IoC</div><div class="v">' + r.rules_checked + '</div></div>'
    + '<div class="stat"><div class="k">Время</div><div class="v">' + r.duration_ms + ' мс</div></div>'
    + '</div>'
    + (r.findings.length
      ? '<table><thead><tr><th>Семейство</th><th>Уровень</th><th>Индикатор</th><th>Файл</th><th>Описание</th></tr></thead><tbody>' + rows + '</tbody></table>'
      : '<p class="note">Совпадений не обнаружено.</p>');

  resultBox.style.display = 'block';
  document.getElementById('dlBtn').onclick = () => {
    const blob = new Blob([JSON.stringify(lastReport, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'midnight-protocol-report.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };
}
</script>
</body>
</html>
"""


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:
        return

    def _is_authorized(self) -> bool:
        if not ACCESS_TOKEN:
            return True
        hdr = self.headers.get("X-Access-Token", "")
        if hdr and hmac.compare_digest(hdr, ACCESS_TOKEN):
            return True
        c = cookies.SimpleCookie(self.headers.get("Cookie", ""))
        if "mp_token" in c and hmac.compare_digest(c["mp_token"].value, ACCESS_TOKEN):
            return True
        return False

    def _is_https(self) -> bool:
        proto = self.headers.get("X-Forwarded-Proto", "")
        return proto.split(",", 1)[0].strip().lower() == "https"

    def _auth_cookie(self) -> str:
        secure = "; Secure" if self._is_https() else ""
        return f"mp_token={ACCESS_TOKEN}; HttpOnly; SameSite=Lax; Path=/{secure}"

    def _send_json(self, status: int, payload: dict[str, Any], extra_headers: dict[str, str] | None = None) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self._send_json(200, {"ok": True, "service": "midnight-protocol"})
            return

        if parsed.path == "/":
            qs = parse_qs(parsed.query)
            tok = (qs.get("token") or [""])[0]
            if ACCESS_TOKEN and tok and hmac.compare_digest(tok, ACCESS_TOKEN):
                # После выдачи cookie токен убирается из адресной строки: иначе он остаётся
                # в истории браузера, закладках и журналах промежуточных прокси.
                self.send_response(303)
                self.send_header("Location", "/")
                self.send_header("Content-Length", "0")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Set-Cookie", self._auth_cookie())
                self.end_headers()
                return
            authed = self._is_authorized()
            html = HTML_PAGE.replace("__NEEDS_AUTH__", "false" if authed else "true").encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(html)
            return

        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > MAX_UPLOAD_BYTES:
            self._send_json(413, {"error": f"Размер файла должен быть от 1 байта до {MAX_UPLOAD_BYTES // (1024 * 1024)} МБ"})
            return

        if parsed.path == "/api/auth":
            try:
                data = json.loads(self.rfile.read(length).decode("utf-8"))
            except Exception:
                self._send_json(400, {"error": "Некорректный JSON"})
                return
            tok = str(data.get("token", ""))
            if not ACCESS_TOKEN or hmac.compare_digest(tok, ACCESS_TOKEN):
                self._send_json(
                    200,
                    {"ok": True},
                    {"Set-Cookie": self._auth_cookie()} if ACCESS_TOKEN else None,
                )
            else:
                self._send_json(401, {"error": "Неверный токен"})
            return

        if parsed.path == "/api/scan":
            if not self._is_authorized():
                self._send_json(401, {"error": "Требуется авторизация"})
                return
            ctype = self.headers.get("Content-Type", "")
            raw_body = self.rfile.read(length)
            filename = "artifact.bin"
            file_bytes = raw_body

            if "multipart/form-data" in ctype:
                msg = BytesParser(policy=email_policy).parsebytes(
                    f"Content-Type: {ctype}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8") + raw_body
                )
                found = False
                for part in msg.iter_parts():
                    if part.get_param("name", header="content-disposition") == "file":
                        filename = part.get_filename() or filename
                        file_bytes = part.get_payload(decode=True) or b""
                        found = True
                        break
                if not found:
                    self._send_json(400, {"error": "Файл не передан"})
                    return

            try:
                report = analyze_artifact(filename, file_bytes)
                self._send_json(200, report)
            except ValueError as err:
                self._send_json(400, {"error": str(err)})
            return

        self._send_json(404, {"error": "Not found"})


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.serve_forever()
