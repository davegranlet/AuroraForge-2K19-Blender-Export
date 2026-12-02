# Changelog

## 1.0.0 — 2026-12-02

- First public release of the standalone WWE 2K19 → Blender exporter.
- glTF 2.0 `.glb` output with skeleton hierarchy, skin, and per-frame animation.
- Six YANM record layouts supported.
- `0x4300`/`0x5300` compact records decoded as placement rotation + translation;
  tertiary stream preserved as an auxiliary curve.
- Verified 2K19 body and facial names.
- Y-down source → glTF Y-up conversion; 1 unit = 1 cm, default output in metres.
- 60 fps source timing preserved frame-for-frame.
- JSON IR and full export report for auditing.
- Blender 4.5.2 import verification and JSON-IR fallback importer.
- 37 automated tests across exporter, PAC pipeline, parser, and decoder.
