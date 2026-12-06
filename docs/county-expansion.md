# Expanding beyond the four launch counties

Survey of the next-largest counties, done December 2026 from web search
results only. None of these files has been downloaded or inspected yet, so
treat "likely" as a lead to check, not a fact. **Decision: launch with
Dallas, Collin, Tarrant and Denton first, get through the 2027 protest
season (April–May), then expand.**

## Coverage

Texas has 254 counties, each with its own appraisal district (a few small
ones share). There is no statewide file with what the comparison needs
(living area, year built, beds/baths, exemptions); each district publishes
its own, in its own format.

The four launch counties hold about 7.2M of roughly 31–32M Texans (~23%).
Adding the eight below would reach roughly 60%.

## Next eight counties

| County | Pop. 2025 | Bulk data | Format | Notes |
|---|---|---|---|---|
| Harris | 5.05M | Free (PDATA) | HCAD's own text files | `building_res`, `fixtures` (bedrooms, baths); GIS joins on 13-digit `HCAD_NUM`. Needs its own adapter. |
| Bexar | 2.16M | Not posted | On request: FTP/CD/DVD via openrecords@bcad.org; fees may apply | County GIS portal has parcels. Do last unless BCAD grants a standing FTP feed. |
| Travis | 1.39M | Free | Standard appraisal export, layout 8.0.25 (same family as Denton) | 2026 certified export + JSON on the public information page. |
| Hidalgo | 0.92M | Free | Monthly parcel shapefile joined to appraisal data; certified exports | Search runs on the same software family, so likely the standard export. |
| Fort Bend | ~0.9M* | Free | "Certified Data Export Roll" + supplements (July 2026) | GIS zips 2021–2026; ArcGIS open data hub. |
| El Paso | ~0.87M* | Free | Current-year appraisal roll export + layout files | ~434k properties. |
| Williamson | ~0.75M* | Free | 2026 certified roll, zip of text files | data.wcad.org portal (exemptions, GIS). |
| Montgomery | ~0.7M* | Free | "Public Appraisal Export" certified rolls 2019–2026, plus JSON | Layout PDFs, GIS parcels. A county copy of MCAD data says commercial use needs MCAD's permission: check terms before commercializing. |

\* From memory; the others are Census Vintage 2025 figures.

Statewide fallback: TxGIO StratMap Land Parcels has parcel shapes, market,
land and improvement values and situs addresses, but no living area or
beds/baths, uneven fields per county, and not every county. Useful for
lat/lon only.

## Plan

1. Generalize the Denton reader into one adapter for the standard
   fixed-width appraisal export, proving it on Travis. Each county still
   needs its own field mapping, fixture and golden-file test (beds, quality
   and condition are filled differently).
2. Add Montgomery and Fort Bend with it.
3. Rework data publishing before Harris (see limits below).
4. Harris (own adapter).
5. El Paso, Hidalgo, Williamson.
6. Bexar, if the district provides data.

## Limits to solve first

- Cloudflare static assets: 20,000 files per Worker (about 6,000 used now).
  Harris alone has over a million homes. Needs larger shards or moving the
  data to R2 or D1.
- GitHub Actions: 2-hour job limit and about 14 GB of disk; Denton's export
  already unzips to about 12 GB. Build each county in its own parallel job.
- The environment's network policy must allow each district's host
  (for example `traviscad.org`) before a session can inspect real files.

## Related idea: tax bills and savings in dollars

Dallas's account pages (and its full roll) list each property's taxing
units and the taxable value for each; the district publishes the rates.
That supports a "Who taxes your home" table and "this protest saves about
$X a year" (per unit: taxable value × rate / 100; exemptions differ by
unit, and the school homestead exemption is a fixed amount while most
others are a percentage). Collin publishes per-unit taxable values
(`PropEntityVal-Public*.csv`) and Denton has `ENTITY_INFO`; Tarrant is
unchecked.

## Sources

- HCAD PDATA: https://hcad.org/hcad-online-services/pdata/ (codebook: https://hcad.org/assets/uploads/pdf/pdataCodebook.pdf)
- BCAD request form: https://bcad.org/wp-content/uploads/2025/11/2025-Online-PIA-Request-Form-2025-10edit.pdf
- TCAD: https://traviscad.org/publicinformation, layout https://traviscad.org/wp-content/largefiles/Legacy8.0.25-Appraisal%20Export%20Layout-v2Revised.pdf
- Hidalgo: https://www.hidalgoad.org/data-downloads
- Fort Bend: https://www.fbcad.org/certified-and-supplements-reports/, https://www.fbcad.org/gis-data/
- El Paso: https://epcad.org/OpenGovernment
- Williamson: https://www.wcad.org/historical-data/
- Montgomery: https://mcad-tx.org/appraisal-data-exports
- StratMap: https://www.geographic.texas.gov/stratmap/land-parcels.html
