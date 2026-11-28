#!/usr/bin/env python3
"""Generates the Savanna Browser icons (light/dark) as SVG: savanna sunset inside a compass dial."""
import math, pathlib

C = 256
R_DISC = 196

def ticks():
    out = []
    for i in range(72):
        a = math.radians(i * 5)
        major = i % 9 == 0
        r1, r2 = R_DISC - 4, R_DISC - (22 if major else 12)
        x1, y1 = C + r1 * math.sin(a), C - r1 * math.cos(a)
        x2, y2 = C + r2 * math.sin(a), C - r2 * math.cos(a)
        out.append(f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" '
                   f'stroke="#fff6e5" stroke-opacity="{.95 if major else .55}" '
                   f'stroke-width="{5 if major else 2.5}" stroke-linecap="round"/>')
    return "".join(out)

DEFS = """<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
 <stop offset="0" stop-color="#3a2f8f"/><stop offset=".38" stop-color="#d9486b"/>
 <stop offset=".62" stop-color="#ff8a3d"/><stop offset=".8" stop-color="#ffc35a"/></linearGradient>
<radialGradient id="sun" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff4c2"/>
 <stop offset=".6" stop-color="#ffd36a"/><stop offset="1" stop-color="#ffb347"/></radialGradient>
<radialGradient id="glow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff0b0" stop-opacity=".55"/>
 <stop offset="1" stop-color="#fff0b0" stop-opacity="0"/></radialGradient>
<linearGradient id="ground" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a2a1c"/>
 <stop offset="1" stop-color="#2a130d"/></linearGradient>
<linearGradient id="rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb347"/>
 <stop offset=".5" stop-color="#e8506a"/><stop offset="1" stop-color="#6a5cff"/></linearGradient>
<linearGradient id="bezel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f2f2f6"/>
 <stop offset="1" stop-color="#c9c9d3"/></linearGradient>
<radialGradient id="shine" cx=".3" cy=".2" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".22"/>
 <stop offset=".5" stop-color="#fff" stop-opacity="0"/></radialGradient>
<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3e3"/>
 <stop offset="1" stop-color="#ffd9b8"/></linearGradient>
<clipPath id="disc"><circle cx="256" cy="256" r="196"/></clipPath>
</defs>"""

SCENE = """<g clip-path="url(#disc)">
<rect x="0" y="0" width="512" height="512" fill="url(#sky)"/>
<circle cx="210" cy="318" r="120" fill="url(#glow)"/>
<circle cx="210" cy="318" r="68" fill="url(#sun)"/>
<path d="M40 330 C 120 316, 190 326, 260 320 C 330 314, 400 322, 480 316 L480 520 L40 520 Z" fill="url(#ground)"/>
<g fill="#24100a">
 <path d="M318 322 C 320 296, 318 272, 312 252 L 320 250 C 326 270, 330 292, 330 322 Z"/>
 <path d="M316 262 C 300 250, 284 240, 268 236 L 270 230 C 288 234, 304 242, 320 254 Z"/>
 <path d="M324 258 C 340 246, 356 238, 374 234 L 376 240 C 358 244, 344 252, 330 264 Z"/>
 <ellipse cx="320" cy="226" rx="86" ry="16"/>
 <ellipse cx="282" cy="218" rx="40" ry="12"/>
 <ellipse cx="356" cy="219" rx="44" ry="12"/>
 <ellipse cx="320" cy="212" rx="34" ry="9"/>
</g>
<g fill="#24100a" opacity=".85">
 <path d="M120 326 l2 -14 l2 14 Z"/><path d="M130 326 l3 -18 l2 18 Z"/><path d="M140 325 l2 -12 l2 12 Z"/>
 <path d="M396 320 l2 -13 l2 13 Z"/><path d="M406 320 l3 -17 l2 17 Z"/>
</g>
</g>"""

NEEDLE = """<g transform="rotate(42 256 256)">
<path d="M256 92 L268 256 L244 256 Z" fill="#fff6e5"/>
<path d="M256 420 L268 256 L244 256 Z" fill="#c8323c"/>
<circle cx="256" cy="256" r="11" fill="#fff6e5" stroke="#5a2a1c" stroke-width="3"/>
</g>"""

def icon(dark: bool) -> str:
    if dark:
        tile = ('<rect x="16" y="16" width="480" height="480" rx="112" fill="#151827"/>'
                '<rect x="17.5" y="17.5" width="477" height="477" rx="110.5" fill="none" stroke="url(#rim)" stroke-width="3" stroke-opacity=".8"/>')
        bezel = '<circle cx="256" cy="256" r="210" fill="#232845"/><circle cx="256" cy="256" r="209" fill="none" stroke="url(#rim)" stroke-width="2.5" stroke-opacity=".7"/>'
    else:
        # light: warm cream/peach tile (a plain white tile looked like a white frame on the light dock)
        tile = '<rect x="16" y="16" width="480" height="480" rx="112" fill="url(#tile)" stroke="#f3c9a3" stroke-width="2"/>'
        bezel = ('<circle cx="256" cy="256" r="210" fill="#fff8ef"/>'
                 '<circle cx="256" cy="256" r="209" fill="none" stroke="url(#rim)" stroke-width="3" stroke-opacity=".75"/>')
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
            + DEFS + tile + bezel + SCENE + ticks() + NEEDLE
            + '<circle cx="256" cy="256" r="196" fill="url(#shine)"/></svg>')

here = pathlib.Path(__file__).parent
(here / "icon-light.svg").write_text(icon(False))
(here / "icon-dark.svg").write_text(icon(True))
print("ok")
