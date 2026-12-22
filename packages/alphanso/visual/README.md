# Alphanso Visual

This directory holds the supplied Alphanso Visual 1.0 ES module and its TypeScript declarations. Import `alphanso-visual.mjs` directly for standalone use. The engine accepts reviewed RGBA frames or a canvas and has no runtime dependencies. It does not open files, identify a project, store profiles or call providers.

`review(source, intent)` returns an editable description, measurements, CSS suggestions and a portable profile. `readProfile` accepts a bounded JSON string and validates its measurements. `compare` checks two sets of measurements. `diff` separately compares pixels of equally sized frames. Geometry and text heights are estimates. A screenshot cannot establish business behavior or identify a font.

The integrating application owns image selection and decoding, consent, rendering and the lifetime of review data. Analyze a committed crop and discard obsolete results when the selection changes. Share only explicitly authorized content. Profiles omit pixels but may still disclose private layout details.

When broad flat fills merge a low-contrast interface, the local analyzer checks narrower color boundaries and aligned bands of light or dark pixels. The optional `analysis.structure` observations describe likely panels, repeated cards, rows and graphic areas. These are geometric estimates. They do not identify text, business functions or what a graphic depicts. Portable version-one profiles keep their existing fields.
