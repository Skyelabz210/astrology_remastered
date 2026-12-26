# tools/data

Source data used only by generators under `tools/`. Nothing here is loaded by the
app at run time.

| File | What | Source | Licence |
| --- | --- | --- | --- |
| `ne_110m_land.geojson` | Natural Earth 1:110m **land** polygons (127 polygons, 5,143 vertices, longitude/latitude degrees) | https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/ (GeoJSON mirror: https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson) | Public domain — Natural Earth needs no permission and no credit (https://www.naturalearthdata.com/about/terms-of-use/) |

`ne_110m_land.geojson` feeds `tools/build-land-mask.mjs`, which rasterises it into
`src/present/land-mask.js` (`npm run landmask:generate`; `npm run landmask:check`
fails if the committed mask has drifted from this file).
