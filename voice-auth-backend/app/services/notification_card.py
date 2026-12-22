"""Aggregate-only notification cards for the local Telegram sender and inbox."""
import base64
import ctypes as ct
from functools import lru_cache
from html import escape
from pathlib import Path

FAILURES = {'refresh', 'refresh_duplicate', 'scan', 'validation', 'setup'}
COLORS = {
    'ok': ('#69f2c3', '#0b9684', 'Aman', '🟢'),
    'wait': ('#ffe08c', '#cc8b2b', 'Belum lengkap', '🟡'),
    'review': ('#ffb775', '#cf621e', 'Perlu ditinjau', '🟠'),
    'fail': ('#ff9298', '#dc375a', 'Ada kegagalan', '🔴'),
}
LABELS = {'health': 'Data Health', 'forensics': 'Data Forensics'}
MONTHS = 'Jan Feb Mar Apr Mei Jun Jul Agu Sep Okt Nov Des'.split()


def summary(items, topics, coverage=None, *, immediate=False):
    rows = []
    for topic in LABELS:
        if not topics[topic]:
            continue
        kinds = [i['kind'] for i in items or () if i['category'] == topic]
        stats = (coverage or {}).get(topic) or {}
        total, complete = stats.get('total', 0), stats.get('complete', 0)
        if kinds:
            state = 'fail' if FAILURES.intersection(kinds) else 'review'
        elif immediate:
            # The immediate notification covers new events only, never imply other topics are safe.
            continue
        else:
            state = 'ok' if items is not None and total and complete == total else 'wait'
        rows.append(dict(topic=topic, state=state, count=len(kinds), total=total, complete=complete))
    priority = ('ok', 'wait', 'review', 'fail')
    state = max((r['state'] for r in rows), key=priority.index, default='wait')
    return dict(rows=rows, state=state, count=sum(r['count'] for r in rows), unavailable=items is None)


def recovery_summary(items, active):
    rows = []
    for topic in LABELS:
        count = sum(i['category'] == topic for i in items)
        if count:
            rows.append(dict(topic=topic, state='ok', count=count))
    return dict(rows=rows, state='ok', count=len(items), remaining=len(active), unavailable=False)


@lru_cache(maxsize=1)
def _logo():
    return base64.b64encode(Path(__file__).with_name('notification-logo.png').read_bytes()).decode('ascii')


@lru_cache(maxsize=1)
def _rsvg():
    # librsvg and gdk-pixbuf are included in the local worker image.
    lib = ct.CDLL('librsvg-2.so.2')
    ptr, size, string = ct.c_void_p, ct.c_size_t, ct.c_char_p
    lib.rsvg_handle_new_from_data.argtypes = [string, size, ptr]
    lib.rsvg_handle_new_from_data.restype = ptr
    lib.rsvg_handle_get_pixbuf.argtypes = [ptr]
    lib.rsvg_handle_get_pixbuf.restype = ptr
    lib.gdk_pixbuf_save_to_bufferv.argtypes = [ptr, ct.POINTER(ptr), ct.POINTER(size), string, ptr, ptr, ptr]
    lib.gdk_pixbuf_save_to_bufferv.restype = ct.c_int
    for func in (lib.g_object_unref, lib.g_free):
        func.argtypes, func.restype = [ptr], None
    return lib


def _png(svg):
    lib = _rsvg()
    buffer, length = ct.c_void_p(), ct.c_size_t()
    handle = lib.rsvg_handle_new_from_data(svg, len(svg), None)
    if not handle:
        raise RuntimeError('Invalid card template')
    pixels = None
    try:
        pixels = lib.rsvg_handle_get_pixbuf(handle)
        if not pixels or not lib.gdk_pixbuf_save_to_bufferv(
                pixels, ct.byref(buffer), ct.byref(length), b'png', None, None, None):
            raise RuntimeError('Card render failed')
        return ct.string_at(buffer, length.value)
    finally:
        lib.g_free(buffer)
        if pixels:
            lib.g_object_unref(pixels)
        lib.g_object_unref(handle)


def render(card, local, *, preview=False, immediate=False):
    """Only the built-in logo, static labels and aggregate counters enter the SVG."""
    state = card['state']
    tone, deep, title, _ = COLORS[state]
    height = 410 if len(card['rows']) == 2 else 326
    title = 'Status belum tersedia' if card['unavailable'] else title
    label = 'TES LAPORAN HARIAN' if preview else 'PERINGATAN BARU' if immediate else 'LAPORAN HARIAN'
    count = f"{card['count']} temuan {'baru' if immediate else 'aktif'}"
    recovery = 'remaining' in card
    if recovery:
        label = 'PEMBARUAN STATUS'
        title = 'Temuan selesai'
        count = f"{card['count']} selesai  ·  {card['remaining']} masih aktif"
    if state == 'wait':
        count = 'Periksa Data Studio' if card['unavailable'] else 'Hasil belum lengkap'
    mark = {
        'ok': 'M384 119l14 14 29-30',
        'fail': 'M405 94v28 M405 139v1',
        'review': 'M385 104h40 M385 118h30 M385 132h18',
        'wait': 'M405 100v18l10 7 M405 95a23 23 0 1 1-0.1 0',
    }[state]
    parts = [f'''<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
      width="1020" height="{height*2}" viewBox="0 0 510 {height}" font-family="DejaVu Sans" fill="#f5fbff">
    <defs>
      <linearGradient id="sky" x2="1" y2="1"><stop stop-color="#09243d"/><stop offset="1" stop-color="#08172c"/></linearGradient>
      <radialGradient id="halo"><stop stop-color="{tone}" stop-opacity=".42"/><stop offset="1" stop-color="{tone}" stop-opacity="0"/></radialGradient>
      <radialGradient id="orb" cx=".32" cy=".21" r=".84"><stop stop-color="#ffffff"/><stop offset=".38" stop-color="{tone}"/><stop offset=".87" stop-color="{deep}"/><stop offset="1" stop-color="#14374b"/></radialGradient>
      <pattern id="stars" width="109" height="93" patternUnits="userSpaceOnUse" fill="#94cbeb" opacity=".32">
        <circle cx="4" cy="30" r=".8"/><circle cx="80" cy="70" r=".65"/><circle cx="52" cy="5" r=".7"/>
      </pattern>
    </defs>
    <rect width="510" height="{height}" fill="url(#sky)"/><rect width="510" height="{height}" fill="url(#stars)"/>
    <ellipse cx="407" cy="120" rx="238" ry="199" fill="url(#halo)"/>
    <image x="9" y="18" width="88" height="30" xlink:href="data:image/png;base64,{_logo()}"/>
    <text x="84" y="40" font-size="18" font-weight="bold" letter-spacing="-.8">CoreAnalytics</text>
    <text x="484" y="40" text-anchor="end" fill="#c2d8e8" font-size="14">{local.day} {MONTHS[local.month-1]} {local:%Y · %H.%M} WIB</text>
    <text x="26" y="97" font-size="12" font-weight="bold" letter-spacing="1.6" fill="#bed8e9">{label}</text>
    <text x="25" y="146" font-size="{24 if card['unavailable'] else 34 if recovery or state!='ok' else 40}" font-weight="bold" letter-spacing="-1" fill="{tone}">{title}</text>
    <text x="26" y="180" font-size="19">{count}</text>
    <circle cx="405" cy="118" r="66" fill="none" stroke="{tone}" opacity=".2"/>
    <circle cx="405" cy="118" r="58" fill="none" stroke="{tone}" opacity=".4"/>
    <circle cx="405" cy="118" r="48" fill="url(#orb)"/>
    <path d="{mark}" stroke="#072239" fill="none" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>''']
    for index, row in enumerate(card['rows']):
        status = row['state']
        tag = {'ok':'Aman', 'wait':'Belum lengkap', 'fail':'Gagal', 'review':'Tinjau'}[status]
        if recovery:
            tag = 'Selesai'
            detail = f"{row['count']} temuan selesai"
        elif row['count']:
            detail = f"{row['count']} temuan {'baru' if immediate else 'aktif'}"
        elif status == 'wait':
            detail = f"{row['complete']} dari {row['total']} dataset diperiksa" if row['total'] else 'Hasil belum tersedia'
        else:
            detail = f"{row['total']} dataset diperiksa"
        path = ('M3 6a9 3 0 1 0 18 0 9 3 0 1 0-18 0M3 6v12a9 3 0 1 0 18 0V6M3 12a9 3 0 1 0 18 0'
                if row['topic']=='health' else 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM8 11l3 3 5-5')
        parts.append(f'''<g transform="translate(26 {222+index*84})">
          <path d="M0 0H458" stroke="#a4ddff" opacity=".2"/>
          <path transform="translate(0 27) scale(1.25)" d="{path}" stroke="#91dfff" fill="none" stroke-width="1.8" stroke-linejoin="round"/>
          <text x="44" y="36" font-size="19" font-weight="bold">{LABELS[row['topic']]}</text>
          <text x="44" y="60" font-size="16" fill="#c1d7e7">{escape(detail)}</text>
          <text x="458" y="47" text-anchor="end" font-size="16" font-weight="bold" fill="{COLORS[status][0]}">{tag}</text>
        </g>''')
    return _png((''.join(parts)+'</svg>').encode())
