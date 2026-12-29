# Pranbhoomi: Echoes of the Black Monsoon (Test Version v0.1)
### প্রাণভূমি: কালো বর্ষার প্রতিধ্বনি

A playable 60 fps **2.5D Bengali-heritage monster-taming RPG** vertical slice built with **Vite + TypeScript + HTML5 2D Canvas + Procedural Web Audio API + IndexedDB** (zero external game engine, 100% original Bengali Pranjib IP).

![Pranbhoomi 1:1 Tight-Cropped RGBA Sprite Contact Sheet](artifacts/sprite_contact_sheet.png)

---

## World & Premise
In the riverland delta of **Meghbhoomi**, humans and elemental spirits called **Pranjib** coexist through *Sur-Bandhon* (Harmonic Resonance). When the **Kalo-Borsha** (Black Monsoon) sweeps north from the estuary—cracking ancient terracotta ward-stones and driving wild spirits into frenzy—you awaken as an apprentice *Nodi-Rokkhi* (River Warden) at **Taltoli Ghat**:

1. **Taltoli Ghat (`তালতলী ঘাট`)** — Read Acharya Rudra's letter at the brass ghat lantern and form your first *Sur-Bandhon* with **Agnipakhi**, **Jalshishu**, or **Baghshabok**.
2. **Banshbon Mist Trail (`বাঁশবন পথ`)** — Traverse monsoon bamboo groves and *Kashful* reed patches, shatter Alpona clay pots for *Tulsi Balm* and *Pran-Kosh* vessels, and battle/capture wild **Jonakipoka**, **Panka-Kachhop**, and **Nishichhaya**.
3. **Lal-Mati Terracotta Shrine (`লালমাটি মন্দির`)** — Confront the corrupted guardian **Kal-Kumbhir** at the fractured Ward-Stone (weaken below 20% HP to purify inside a *Pran-Kosh*, or defeat directly to restore the First Ward-Seal and unlock free-roam rematches).

---

## Core Engineering Highlights
- **Grounded 2.5D Overworld (`src/render/overworldRenderer.ts`, `src/sim/overworldSim.ts`):**
  - Horizon-split `0.24×` upper parallax with `6 px` feathered join + exact `1.0×` world-locked walkable floor (`(0, 0)` foot drift).
  - Elliptical solid prop collisions (`rx = solidRadius - 14`, `rz = round(solidRadius * 0.45) + 4`) with smooth Z-glide shoulder bevel, ascending-`z` Y-sorting, `0.86×–1.10×` depth scaling, Two-Layer AO Contact Shadows (`+3 px` visual sink), and a live 3-zone connected minimap.
- **Upgraded Tactical 2.5D Battle System (`src/sim/battleSim.ts`, `src/render/battleRenderer.ts`, `src/render/vfxRecipes.ts`, `src/ui/battleHud.ts`):**
  - 100% pure headless deterministic simulation (`Mulberry32` PRNG, `0` DOM/browser tokens in `src/sim/`).
  - 8 Bengali Elemental Types (*Agni*, *Nodi*, *Briksho*, *Bidyut*, *Chhaya*, *Mati*, *Batash*, *Pran*), 16 layered Canvas move VFX recipes, `60–90 ms` impact hitstop, `<= 6 px` directional screen shake, **Sur Gauge** (`1.35×` **Sur-Awaken** golden Alpona aura + ink-flash), `1× / 2×` speed toggle, and slide-over **Check Record** turn log.
- **Procedural Bengali Web Audio (`src/audio/soundEngine.ts`):**
  - Zero external audio files — real-time pentatonic *Ektara*/*Dotara* plucks, *Dhol*/*Tabla* battle pulses, filtered monsoon rain bed, and elemental move synths routed through a `DynamicsCompressorNode` (`-14 dB`, `6:1`, `0.72` master gain).
- **IndexedDB Primary Save Layer (`src/storage/saveStore.ts`):**
  - Stores party, Sanctuary reserve box, bag, discovered species dex, story flags, and persistent `zoneMemory` in `pranbhoomi_db` (`saveVersion: 1`) with JSON export/import backup.

---

## Quick Start & Verification

```bash
npm install
npm run dev                          # Start local dev server
npm run build                        # TypeScript strict check + production Vite bundle
node tools/run-checks.mjs            # Pure headless sim & < 1s unit test suite (--prove-broken supported)
node tools/verify-assets.mjs --prove-broken
```
