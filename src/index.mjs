import { readFileSync } from "node:fs";

const TIERS_DATA = JSON.parse(
  readFileSync(new URL("../data/nmfc-2025-1-density-tiers.json", import.meta.url), "utf8")
);

export const CUBIC_INCHES_PER_CUBIC_FOOT = TIERS_DATA.constants.cubicInchesPerCubicFoot;
export const KG_TO_LB = TIERS_DATA.constants.kgToLb;
export const CM_TO_IN = 1 / TIERS_DATA.constants.cmPerInch;
export const CRITICAL_BOUNDARY_THRESHOLD_PCF = TIERS_DATA.constants.criticalBoundaryThresholdPcf;
export const NMFC_ESTIMATE_DISCLAIMER = TIERS_DATA.disclaimer;

export const DOCKET_2025_1_TIERS = Object.freeze(
  TIERS_DATA.tiers.map((tier) => Object.freeze({ ...tier }))
);

export const VALID_FREIGHT_CLASSES = Object.freeze([...TIERS_DATA.validFreightClasses]);

const VALID_FREIGHT_CLASS_SET = new Set(VALID_FREIGHT_CLASSES);
const DOCKET_2025_BOUNDARIES = Object.freeze([1, 2, 4, 6, 8, 10, 12, 15, 22.5, 30, 35, 50]);

export const US_STATE_CODES = Object.freeze([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID",
  "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO",
  "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA",
  "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
]);

const US_STATE_SET = new Set(US_STATE_CODES);
const DIGITS_ONLY_RE = /^\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ZIP_RE = /^\d{5}(-\d{4})?$/;
const HAZMAT_UN_RE = /^(UN|NA)\d{4}$/i;
const NON_ASCII_CODE128B_RE = /[^\x20-\x7E]/;

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function isValidIsoDate(dateStr) {
  if (!DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/* ============================================================================
 * 1. NMFTA Docket 2025-1 13-Tier Density & Freight Class Calculator
 * ============================================================================ */

/**
 * Looks up the NMFTA Docket 2025-1 13-tier freight class row for a positive density in PCF (lb/cu ft).
 * Returns null for non-finite or non-positive PCF values.
 */
export function lookupDensityTier(densityPcf) {
  if (typeof densityPcf !== "number" || !Number.isFinite(densityPcf) || densityPcf <= 0) {
    return null;
  }
  for (const row of DOCKET_2025_1_TIERS) {
    const meetsMin = densityPcf >= row.minPcfInclusive;
    const meetsMax = row.maxPcfExclusive === null || densityPcf < row.maxPcfExclusive;
    if (meetsMin && meetsMax) {
      return row;
    }
  }
  return DOCKET_2025_1_TIERS[DOCKET_2025_1_TIERS.length - 1] ?? null;
}

/**
 * Returns a proximity warning when PCF sits within `thresholdPcf` (default 0.35 PCF)
 * of a Docket 2025-1 tier cutoff where carrier optical dimensioners frequently trigger reclasses.
 */
export function evaluateBoundaryAlert(
  densityPcf,
  thresholdPcf = CRITICAL_BOUNDARY_THRESHOLD_PCF
) {
  if (typeof densityPcf !== "number" || !Number.isFinite(densityPcf) || densityPcf <= 0) {
    return null;
  }
  const currentTier = lookupDensityTier(densityPcf);
  if (!currentTier) return null;

  let closestBoundary = null;
  let closestDist = Number.POSITIVE_INFINITY;
  for (const boundary of DOCKET_2025_BOUNDARIES) {
    const dist = Math.abs(densityPcf - boundary);
    if (dist <= thresholdPcf + 1e-9 && dist < closestDist) {
      closestDist = dist;
      closestBoundary = boundary;
    }
  }
  if (closestBoundary === null) return null;

  const isBelow = densityPcf < closestBoundary;
  const adjacentProbe = isBelow ? closestBoundary + 0.01 : Math.max(0.01, closestBoundary - 0.01);
  const adjacentTier = lookupDensityTier(adjacentProbe);
  if (!adjacentTier || adjacentTier.freightClass === currentTier.freightClass) return null;

  return {
    boundaryPcf: closestBoundary,
    distancePcf: round2(closestDist),
    direction: isBelow ? "below" : "above",
    currentClass: currentTier.freightClass,
    adjacentClass: adjacentTier.freightClass,
    message: isBelow
      ? `Within ${closestDist.toFixed(2)} PCF below the ${closestBoundary} PCF cutoff (Class ${currentTier.freightClass} vs. lower-rate Class ${adjacentTier.freightClass}). Re-measure tightly without overhang and confirm gross scale weight.`
      : `Only ${closestDist.toFixed(2)} PCF above the ${closestBoundary} PCF floor (Class ${currentTier.freightClass} vs. higher-rate Class ${adjacentTier.freightClass}). Small wrap overhang can trigger carrier reclass to Class ${adjacentTier.freightClass}.`,
  };
}

/**
 * Calculates cubic feet, PCF density, and NMFTA Docket 2025-1 13-tier Freight Class.
 *
 * Dimensions (`lengthIn`, `widthIn`, `heightIn`) are per handling unit / pallet.
 * `weightLb` is total gross weight across all `pieces` on the line (matching standard LTL BOL entry).
 * Optional `dimensionUnit: "cm"` and `weightUnit: "kg"` are also supported.
 */
export function calculateFreightClass(input) {
  if (!input || typeof input !== "object") {
    throw new TypeError("Input must be an object with dimensions and weight.");
  }

  const pieces = input.pieces ?? input.handlingUnits ?? 1;
  if (typeof pieces !== "number" || !Number.isInteger(pieces) || pieces <= 0) {
    throw new RangeError("pieces must be a positive integer.");
  }

  const dimensionUnit = input.dimensionUnit ?? "in";
  if (dimensionUnit !== "in" && dimensionUnit !== "cm") {
    throw new RangeError('dimensionUnit must be "in" or "cm".');
  }

  const weightUnit = input.weightUnit ?? "lb";
  if (weightUnit !== "lb" && weightUnit !== "kg") {
    throw new RangeError('weightUnit must be "lb" or "kg".');
  }

  const rawL = input.lengthIn ?? input.length;
  const rawW = input.widthIn ?? input.width;
  const rawH = input.heightIn ?? input.height;
  const rawWeight = input.weightLb ?? input.weight;

  for (const [name, val] of [
    ["length", rawL],
    ["width", rawW],
    ["height", rawH],
    ["weight", rawWeight],
  ]) {
    if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
      throw new RangeError(`${name} must be a positive finite number.`);
    }
  }

  const lengthInRaw = dimensionUnit === "cm" ? rawL * CM_TO_IN : rawL;
  const widthInRaw = dimensionUnit === "cm" ? rawW * CM_TO_IN : rawW;
  const heightInRaw = dimensionUnit === "cm" ? rawH * CM_TO_IN : rawH;
  const weightLbRaw = weightUnit === "kg" ? rawWeight * KG_TO_LB : rawWeight;

  const unitCubicFeetRaw =
    (lengthInRaw * widthInRaw * heightInRaw) / CUBIC_INCHES_PER_CUBIC_FOOT;
  const totalCubicFeetRaw = unitCubicFeetRaw * pieces;
  const densityPcfRaw = weightLbRaw / totalCubicFeetRaw;

  const tier = lookupDensityTier(densityPcfRaw);
  if (!tier) {
    throw new RangeError("Calculated density fell outside valid positive bounds.");
  }

  return {
    pieces,
    lengthIn: round2(lengthInRaw),
    widthIn: round2(widthInRaw),
    heightIn: round2(heightInRaw),
    unitCubicFeet: round2(unitCubicFeetRaw),
    totalCubicFeet: round2(totalCubicFeetRaw),
    weightLb: round2(weightLbRaw),
    densityPcf: round2(densityPcfRaw),
    densityPcfRaw,
    freightClass: tier.freightClass,
    subNumber: tier.subNumber,
    subLabel: tier.subLabel,
    pcfRangeLabel: tier.pcfRangeLabel,
    changedIn2025: tier.changedIn2025,
    boundaryAlert: evaluateBoundaryAlert(densityPcfRaw),
    disclaimer: NMFC_ESTIMATE_DISCLAIMER,
  };
}

/**
 * Calculates per-line and combined shipment PCF density and Docket 2025-1 freight class
 * across multiple pallet or piece lines.
 */
export function calculateMultiPalletFreightClass(lines) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new TypeError("lines must be a non-empty array.");
  }

  const results = lines.map((line) => calculateFreightClass(line));
  let totalPieces = 0;
  let totalCubicFeetRaw = 0;
  let totalWeightLbRaw = 0;

  for (const res of results) {
    totalPieces += res.pieces;
    totalCubicFeetRaw +=
      ((res.lengthIn * res.widthIn * res.heightIn) / CUBIC_INCHES_PER_CUBIC_FOOT) * res.pieces;
    totalWeightLbRaw += res.weightLb;
  }

  const combinedPcfRaw = totalWeightLbRaw / totalCubicFeetRaw;
  const combinedTier = lookupDensityTier(combinedPcfRaw);

  return {
    lines: results,
    totalPieces,
    totalCubicFeet: round2(totalCubicFeetRaw),
    totalWeightLb: round2(totalWeightLbRaw),
    combinedDensityPcf: round2(combinedPcfRaw),
    combinedFreightClass: combinedTier.freightClass,
    combinedSubLabel: combinedTier.subLabel,
    combinedBoundaryAlert: evaluateBoundaryAlert(combinedPcfRaw),
    disclaimer: NMFC_ESTIMATE_DISCLAIMER,
  };
}

/* ============================================================================
 * 2. GS1 / VICS 17-Digit Bill of Lading Number (Modulo-10 Check Digit)
 * ============================================================================ */

/**
 * Standard GS1 Modulo-10 check digit calculation.
 * Processes digits from right to left with alternating weights 3, 1, 3, 1...
 * Used for 17-digit VICS BOL numbers (16-digit base + 1 check digit), SSCC-18, and GTINs.
 */
export function computeGs1CheckDigit(digits) {
  const clean = String(digits ?? "").trim();
  if (!clean || !DIGITS_ONLY_RE.test(clean)) {
    throw new Error("GS1 check digit input must contain digits only.");
  }
  let sum = 0;
  for (let i = clean.length - 1, pos = 0; i >= 0; i -= 1, pos += 1) {
    const d = clean.charCodeAt(i) - 48;
    sum += d * (pos % 2 === 0 ? 3 : 1);
  }
  return String((10 - (sum % 10)) % 10);
}

/**
 * Builds a valid 17-digit VICS Bill of Lading number from a 6-9 digit GS1 Company Prefix
 * and a numeric serial (left-padded with zeros to form the 16-digit base).
 */
export function buildVicsBolNumber(prefixRaw, serialRaw) {
  const prefix = String(prefixRaw ?? "").replace(/\D/g, "");
  if (prefix.length < 6 || prefix.length > 9) {
    throw new Error("GS1 Company Prefix must be 6 to 9 digits.");
  }
  const serialLen = 16 - prefix.length;
  const serialDigits = String(serialRaw ?? "").replace(/\D/g, "");
  if (serialDigits.length > serialLen) {
    throw new Error(
      `Serial number must be at most ${serialLen} digits for a ${prefix.length}-digit prefix.`
    );
  }
  const serialPadded = (serialDigits || "1").padStart(serialLen, "0");
  const base16 = `${prefix}${serialPadded}`;
  const checkDigit = computeGs1CheckDigit(base16);
  return {
    prefix,
    serialPadded,
    base16,
    checkDigit,
    vicsBolNumber: `${base16}${checkDigit}`,
  };
}

/**
 * Verifies whether a string is a valid 17-digit VICS BOL number with matching GS1 Mod-10 check digit.
 */
export function isValidVicsBol17(value) {
  const clean = String(value ?? "").trim();
  if (!/^\d{17}$/.test(clean)) return false;
  return computeGs1CheckDigit(clean.slice(0, 16)) === clean.slice(16);
}

/**
 * Detailed 17-digit VICS BOL verification returning expected vs. actual check digit on failure.
 */
export function validateVicsBol17(value) {
  const clean = String(value ?? "").trim();
  if (!clean) {
    return { valid: false, reason: "VICS BOL number is empty." };
  }
  if (!/^\d{17}$/.test(clean)) {
    return {
      valid: false,
      vicsBolNumber: clean,
      reason: `Expected exactly 17 numeric digits (received ${clean.length} characters).`,
    };
  }
  const expectedCheckDigit = computeGs1CheckDigit(clean.slice(0, 16));
  const actualCheckDigit = clean.slice(16);
  if (expectedCheckDigit !== actualCheckDigit) {
    return {
      valid: false,
      vicsBolNumber: clean,
      expectedCheckDigit,
      actualCheckDigit,
      reason: `Invalid GS1 Modulo-10 check digit: expected ${expectedCheckDigit}, got ${actualCheckDigit}.`,
    };
  }
  return {
    valid: true,
    vicsBolNumber: clean,
    expectedCheckDigit,
    actualCheckDigit,
  };
}

/* ============================================================================
 * 3. Pre-Dispatch US LTL Bill of Lading Field Validator
 * ============================================================================ */

/**
 * Validates common required US LTL Bill of Lading fields before carrier tender:
 * - BOL number (Code 128B printable ASCII; optional strict 17-digit VICS check)
 * - Shipper, Consignee, and (when third_party terms) Third-Party Billing addresses
 * - Line items: positive integer pieces/handling units, positive weight, description, valid NMFC class
 * - DOT 49 CFR Hazmat checks: UN/NA ID number (§ 172.202) and 24-hour emergency phone (§ 172.604)
 * - Blind BOL origin-shipper confidentiality leak guard
 * - Declared vs. summed total weight & piece count consistency
 */
export function validateBolShipment(bol, options = {}) {
  const errors = [];
  const warnings = [];

  if (!bol || typeof bol !== "object") {
    return {
      valid: false,
      errors: [{ code: "INVALID_DOCUMENT", field: "root", message: "BOL document must be an object." }],
      warnings: [],
      totals: { lineCount: 0, totalPieces: 0, totalWeight: 0, hasHazmat: false },
    };
  }

  const pushError = (code, field, message, lineIndex) => {
    const issue = { code, severity: "error", field, message };
    if (typeof lineIndex === "number") {
      issue.lineIndex = lineIndex;
      issue.lineNumber = lineIndex + 1;
    }
    errors.push(issue);
  };

  const pushWarning = (code, field, message, lineIndex) => {
    const issue = { code, severity: "warning", field, message };
    if (typeof lineIndex === "number") {
      issue.lineIndex = lineIndex;
      issue.lineNumber = lineIndex + 1;
    }
    warnings.push(issue);
  };

  // Header checks
  const bolNumber = String(bol.bolNumber ?? "").trim();
  if (!bolNumber) {
    pushError("MISSING_BOL_NUMBER", "bolNumber", "BOL Number is required.");
  } else {
    if (NON_ASCII_CODE128B_RE.test(bolNumber)) {
      pushError(
        "INVALID_BARCODE_NON_ASCII",
        "bolNumber",
        "BOL Number contains non-ASCII characters that Code 128B barcodes cannot encode cleanly."
      );
    }
    if (options.requireVics17) {
      const vicsCheck = validateVicsBol17(bolNumber);
      if (!vicsCheck.valid) {
        pushError("INVALID_VICS_BOL_17", "bolNumber", `VICS BOL check failed: ${vicsCheck.reason}`);
      }
    }
  }

  if (bol.shipDate !== undefined && bol.shipDate !== null && String(bol.shipDate).trim() !== "") {
    if (!isValidIsoDate(String(bol.shipDate).trim())) {
      pushError("INVALID_SHIP_DATE", "shipDate", "Ship Date must be a valid YYYY-MM-DD calendar date.");
    }
  }

  // Party validation helper
  const validateParty = (key, label, party) => {
    if (!party || typeof party !== "object") {
      pushError(`MISSING_${key.toUpperCase()}`, key, `${label} object is required.`);
      return;
    }
    if (!String(party.name ?? "").trim()) {
      pushError(`MISSING_${key.toUpperCase()}_NAME`, `${key}.name`, `${label} name is required.`);
    }
    if (!String(party.address1 ?? "").trim()) {
      pushError(
        `MISSING_${key.toUpperCase()}_ADDRESS`,
        `${key}.address1`,
        `${label} street address is required.`
      );
    }
    if (!String(party.city ?? "").trim()) {
      pushError(`MISSING_${key.toUpperCase()}_CITY`, `${key}.city`, `${label} city is required.`);
    }
    const state = String(party.state ?? "").trim().toUpperCase();
    if (!state) {
      pushError(`MISSING_${key.toUpperCase()}_STATE`, `${key}.state`, `${label} state code is required.`);
    } else if (!US_STATE_SET.has(state)) {
      pushWarning(
        `NON_US_STATE_${key.toUpperCase()}`,
        `${key}.state`,
        `${label} state "${state}" is not a standard 2-letter US state code.`
      );
    }
    const zip = String(party.zip ?? "").trim();
    if (!zip) {
      pushError(`MISSING_${key.toUpperCase()}_ZIP`, `${key}.zip`, `${label} ZIP code is required.`);
    } else if (!ZIP_RE.test(zip)) {
      pushWarning(
        `INVALID_ZIP_${key.toUpperCase()}`,
        `${key}.zip`,
        `${label} ZIP "${zip}" does not match standard US 5-digit or ZIP+4 format.`
      );
    }
  };

  validateParty("shipper", "Shipper", bol.shipper);
  validateParty("consignee", "Consignee", bol.consignee);
  if (bol.freightChargeTerms === "third_party") {
    validateParty("thirdParty", "Third-Party Billing", bol.thirdParty);
  }

  // Line items
  const items = Array.isArray(bol.lineItems) ? bol.lineItems : [];
  let totalPieces = 0;
  let totalWeight = 0;
  let hasHazmat = false;

  if (items.length === 0) {
    pushError("NO_LINE_ITEMS", "lineItems", "At least one commodity line item is required.");
  }

  items.forEach((item, index) => {
    const lineNum = index + 1;
    const prefix = `lineItems[${index}]`;
    const units = item?.pieces ?? item?.handlingUnits;
    const weight = item?.weight;

    if (typeof units !== "number" || !Number.isInteger(units) || units <= 0) {
      pushError(
        "INVALID_LINE_PIECES",
        `${prefix}.pieces`,
        `Line #${lineNum}: Pieces / handling units must be a positive integer.`,
        index
      );
    } else {
      totalPieces += units;
    }

    if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) {
      pushError(
        "INVALID_LINE_WEIGHT",
        `${prefix}.weight`,
        `Line #${lineNum}: Weight must be a positive number.`,
        index
      );
    } else {
      totalWeight += weight;
    }

    if (!String(item?.commodityDescription ?? "").trim()) {
      pushError(
        "MISSING_COMMODITY_DESC",
        `${prefix}.commodityDescription`,
        `Line #${lineNum}: Commodity description is required.`,
        index
      );
    }

    if (
      item?.freightClass !== undefined &&
      item?.freightClass !== null &&
      String(item.freightClass).trim() !== ""
    ) {
      const parsedClass = Number(String(item.freightClass).trim());
      if (!Number.isFinite(parsedClass) || !VALID_FREIGHT_CLASS_SET.has(parsedClass)) {
        pushError(
          "INVALID_FREIGHT_CLASS",
          `${prefix}.freightClass`,
          `Line #${lineNum}: Freight Class "${item.freightClass}" is not a valid NMFC class.`,
          index
        );
      }
    }

    if (item?.isHazmat) {
      hasHazmat = true;
      const un = String(item.hazmatUnNumber ?? "").trim();
      if (!un) {
        pushError(
          "MISSING_HAZMAT_UN",
          `${prefix}.hazmatUnNumber`,
          `Line #${lineNum}: Marked Hazmat (HM) — a UN/NA identification number (e.g., UN1263) is required under 49 CFR § 172.202.`,
          index
        );
      } else if (!HAZMAT_UN_RE.test(un)) {
        pushWarning(
          "HAZMAT_UN_FORMAT",
          `${prefix}.hazmatUnNumber`,
          `Line #${lineNum}: Hazmat ID "${un}" does not match standard UN/NA four-digit format (e.g., UN1263).`,
          index
        );
      }
    }
  });

  if (hasHazmat && !String(bol.hazmatEmergencyPhone ?? "").trim()) {
    pushError(
      "MISSING_HAZMAT_PHONE",
      "hazmatEmergencyPhone",
      "Hazmat shipment requires a 24-hour emergency response telephone number under 49 CFR § 172.604."
    );
  }

  // Blind BOL origin-shipper confidentiality guard
  if (bol.blindShipment && bol.shipper) {
    const realName = String(bol.shipper.name ?? "").trim();
    const realAddr = String(bol.shipper.address1 ?? "").trim();
    const notesLower = String(bol.specialInstructions ?? "").toLowerCase();
    const blindLower = [bol.blindShipper?.name ?? "", bol.blindShipper?.address1 ?? ""]
      .join("\n")
      .toLowerCase();

    const leakedInNotes =
      (realName.length >= 3 && notesLower.includes(realName.toLowerCase())) ||
      (realAddr.length >= 5 && notesLower.includes(realAddr.toLowerCase()));
    const leakedInDisplay =
      (realName.length >= 3 && blindLower.includes(realName.toLowerCase())) ||
      (realAddr.length >= 5 && blindLower.includes(realAddr.toLowerCase()));

    if (leakedInNotes) {
      pushError(
        "BLIND_ORIGIN_LEAK_IN_NOTES",
        "specialInstructions",
        "Blind BOL privacy block: Special Instructions contains the real origin shipper name or street address."
      );
    } else if (leakedInDisplay) {
      pushError(
        "BLIND_ORIGIN_LEAK_IN_DISPLAY",
        "blindShipper.name",
        "Blind BOL privacy block: Blind Shipper display repeats the real origin shipper name or street address."
      );
    }
  }

  totalWeight = round2(totalWeight);

  // Declared totals cross-check
  if (
    bol.declaredTotalPieces !== undefined &&
    bol.declaredTotalPieces !== null &&
    Number.isFinite(bol.declaredTotalPieces)
  ) {
    if (Math.abs(totalPieces - bol.declaredTotalPieces) > 0.001) {
      pushError(
        "PIECES_SUM_MISMATCH",
        "declaredTotalPieces",
        `Total pieces mismatch: declared ${bol.declaredTotalPieces}, but line items sum to ${totalPieces}.`
      );
    }
  }

  if (
    bol.declaredTotalWeight !== undefined &&
    bol.declaredTotalWeight !== null &&
    Number.isFinite(bol.declaredTotalWeight)
  ) {
    const delta = round2(totalWeight - bol.declaredTotalWeight);
    if (Math.abs(delta) > 0.01) {
      pushError(
        "WEIGHT_SUM_MISMATCH",
        "declaredTotalWeight",
        `Total weight mismatch: declared ${bol.declaredTotalWeight}, but line items sum to ${totalWeight}.`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    totals: {
      lineCount: items.length,
      totalPieces,
      totalWeight,
      hasHazmat,
    },
  };
}
