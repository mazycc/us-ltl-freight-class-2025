# us-ltl-freight-class-2025

Zero-dependency Node.js (ESM) utility and CLI for US LTL shipping teams and warehouse integrations:

- **NMFTA NMFC Docket 2025-1 (13-Tier) Density Calculator**: Computes cubic feet, PCF (pounds per cubic foot), advisory freight class (`Sub 1`–`Sub 13`), and critical cutoff proximity warnings (`±0.35 PCF`) for single or multi-pallet loads.
- **17-Digit VICS Bill of Lading Number Generator & Validator**: Implements the standard GS1 Modulo-10 check-digit algorithm (right-to-left alternating weights `3, 1, 3, 1...`) for 6–9 digit GS1 Company Prefixes.
- **Pre-Dispatch BOL Field Validator**: Checks required shipper/consignee/third-party fields, Code 128B printable ASCII compatibility, DOT 49 CFR Hazmat UN/NA numbers (`§ 172.202`) and 24-hour emergency phones (`§ 172.604`), Blind BOL origin-shipper confidentiality leaks, and declared-vs-summed weight/piece totals.

Requires **Node.js 18+** with **zero runtime dependencies**.

---

## Quick Start (ESM API)

```js
import {
  calculateFreightClass,
  buildVicsBolNumber,
  isValidVicsBol17,
  validateBolShipment,
} from "./src/index.mjs";

// 1. Calculate PCF density & NMFC Docket 2025-1 class (2 pallets @ 48x40x48 in, 1,270 lb total)
const estimate = calculateFreightClass({
  lengthIn: 48,
  widthIn: 40,
  heightIn: 48,
  weightLb: 1270,
  pieces: 2,
});
console.log(estimate.densityPcf);    // 11.91
console.log(estimate.freightClass);  // 92.5
console.log(estimate.boundaryAlert); // Warns: 0.09 PCF below 12.0 PCF cutoff (Class 85)

// 2. Build & verify a 17-digit VICS BOL number with GS1 Modulo-10 check digit
const vics = buildVicsBolNumber("0400001", "1001");
console.log(vics.vicsBolNumber);            // "04000010000010013"
console.log(isValidVicsBol17(vics.vicsBolNumber)); // true

// 3. Validate pre-dispatch BOL payload (including DOT 49 CFR Hazmat rules)
const check = validateBolShipment(
  {
    bolNumber: vics.vicsBolNumber,
    shipDate: "2026-04-15",
    shipper: { name: "Acme Supply", address1: "100 Dock Rd", city: "Chicago", state: "IL", zip: "60609" },
    consignee: { name: "Delta DC", address1: "200 Freight Ave", city: "Dallas", state: "TX", zip: "75247" },
    lineItems: [
      { pieces: 2, commodityDescription: "Palletized Hardware", freightClass: "92.5", weight: 1270, isHazmat: false },
    ],
  },
  { requireVics17: true }
);
console.log(check.valid); // true
```

---

## CLI Usage (`ltl-check`)

```bash
# Calculate density & NMFC Docket 2025-1 freight class
node bin/ltl-check.mjs class --length 48 --width 40 --height 48 --weight 1270 --pieces 2

# Build a 17-digit VICS BOL number from a 6-9 digit GS1 prefix and serial
node bin/ltl-check.mjs vics-build --prefix 0400001 --serial 1001

# Verify an existing 17-digit VICS BOL check digit
node bin/ltl-check.mjs vics-verify 04000010000010013

# Validate a shipment JSON file (add --vics to enforce 17-digit VICS Mod-10 format)
node bin/ltl-check.mjs validate ./shipment.json --vics

# Print the full 13-tier NMFC Docket 2025-1 reference table
node bin/ltl-check.mjs table
```

Add `--json` to any subcommand for machine-readable output.

---

## NMFTA NMFC Docket 2025-1 13-Tier Density Scale

Effective **July 19, 2025**, NMFTA expanded the full-scale density table from 11 tiers to **13 tiers** by splitting shipments at `30+ PCF` into Class `60` (`30–<35 PCF`), Class `55` (`35–<50 PCF`), and Class `50` (`50+ PCF`).

Formula:

```text
Unit Cubic Feet  = (Length_in × Width_in × Height_in) / 1728
Total Cubic Feet = Unit Cubic Feet × Handling Units
Density (PCF)    = Total Gross Weight (lb) / Total Cubic Feet
```

| Sub | Density Range (PCF) | Freight Class | 2025-1 Change |
| :--- | :--- | :---: | :---: |
| Sub 1 | Less than 1 | **400** | — |
| Sub 2 | 1 but less than 2 | **300** | — |
| Sub 3 | 2 but less than 4 | **250** | — |
| Sub 4 | 4 but less than 6 | **175** | — |
| Sub 5 | 6 but less than 8 | **125** | — |
| Sub 6 | 8 but less than 10 | **100** | — |
| Sub 7 | 10 but less than 12 | **92.5** | — |
| Sub 8 | 12 but less than 15 | **85** | — |
| Sub 9 | 15 but less than 22.5 | **70** | — |
| Sub 10 | 22.5 but less than 30 | **65** | — |
| Sub 11 | 30 but less than 35 | **60** | Split in 2025-1 |
| Sub 12 | 35 but less than 50 | **55** | New in 2025-1 |
| Sub 13 | 50 or greater | **50** | New in 2025-1 |

The raw machine-readable JSON table is bundled at [`data/nmfc-2025-1-density-tiers.json`](./data/nmfc-2025-1-density-tiers.json).

---

## Testing

Run the built-in `node --test` suite (zero dev dependencies):

```bash
npm test
```

---

## 6-Page Quick Reference Guide (PDF)

Download the printable **US LTL Bill of Lading & NMFC Docket 2025-1 Quick Reference (2026 Edition)** — covers Straight vs. VICS BOL selection, the 13-tier Docket 2025-1 density table, 4×6 Code 128B label specs, and a pre-dispatch dock audit checklist:

- Browse in repo: [`docs/US_LTL_BOL_and_NMFC_2025_Quick_Reference.pdf`](./docs/US_LTL_BOL_and_NMFC_2025_Quick_Reference.pdf)
- Direct download: [Latest Release PDF (`v1.0.0`)](https://github.com/mazycc/us-ltl-freight-class-2025/releases/download/v1.0.0/US_LTL_BOL_and_NMFC_2025_Quick_Reference.pdf)

---

## Browser Tools & References

For dock staff who prefer a browser-local visual workflow (multi-pallet height-savings analysis, printable US Letter BOL PDFs, or scannable ISO/IEC 15417 Code 128B barcodes without running a CLI):

- Interactive multi-pallet density & Docket 2025-1 calculator: [bolforms.com/freight-class-calculator](https://bolforms.com/freight-class-calculator)
- Interactive 17-digit VICS BOL number & Code 128B barcode generator: [bolforms.com/bol-number-generator](https://bolforms.com/bol-number-generator)

> **Compliance Notice:** Density-based freight class results are advisory estimates only. Always confirm official NMFC item numbers, sub-provisions, carrier tariffs, and DOT 49 CFR hazardous-materials requirements prior to freight tender.

## License

[MIT](./LICENSE)
