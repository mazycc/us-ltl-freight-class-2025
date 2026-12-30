import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  DOCKET_2025_1_TIERS,
  buildVicsBolNumber,
  calculateFreightClass,
  calculateMultiPalletFreightClass,
  computeGs1CheckDigit,
  evaluateBoundaryAlert,
  isValidVicsBol17,
  lookupDensityTier,
  validateBolShipment,
  validateVicsBol17,
} from "../src/index.mjs";

const CLI_PATH = fileURLToPath(new URL("../bin/ltl-check.mjs", import.meta.url));

function makeValidShipment(overrides = {}) {
  return {
    bolNumber: "04000010000010013",
    shipDate: "2026-04-15",
    freightChargeTerms: "prepaid",
    shipper: {
      name: "Midwest Hardware Supply LLC",
      address1: "1420 Industrial Pkwy",
      city: "Chicago",
      state: "IL",
      zip: "60609",
    },
    consignee: {
      name: "Lone Star Distribution Center",
      address1: "8800 Logistics Blvd",
      city: "Dallas",
      state: "TX",
      zip: "75247",
    },
    lineItems: [
      {
        pieces: 2,
        commodityDescription: "Palletized Steel Brackets",
        freightClass: "70",
        weight: 1400,
        isHazmat: false,
        hazmatUnNumber: "",
      },
    ],
    declaredTotalPieces: 2,
    declaredTotalWeight: 1400,
    hazmatEmergencyPhone: "",
    specialInstructions: "Call receiving 24h prior to delivery.",
    ...overrides,
  };
}

test("1. DOCKET_2025_1_TIERS exposes exactly 13 contiguous tiers", () => {
  assert.equal(DOCKET_2025_1_TIERS.length, 13);
  for (let i = 0; i < DOCKET_2025_1_TIERS.length; i += 1) {
    assert.equal(DOCKET_2025_1_TIERS[i].subNumber, i + 1);
    if (i > 0) {
      assert.equal(
        DOCKET_2025_1_TIERS[i].minPcfInclusive,
        DOCKET_2025_1_TIERS[i - 1].maxPcfExclusive
      );
    }
  }
  assert.equal(DOCKET_2025_1_TIERS[12].maxPcfExclusive, null);
});

test("2. lookupDensityTier matches all 13 Docket 2025-1 exact lower & upper boundaries", () => {
  const cases = [
    [0.01, 400, 1],
    [0.999, 400, 1],
    [1.0, 300, 2],
    [1.999, 300, 2],
    [2.0, 250, 3],
    [3.999, 250, 3],
    [4.0, 175, 4],
    [5.999, 175, 4],
    [6.0, 125, 5],
    [7.999, 125, 5],
    [8.0, 100, 6],
    [9.999, 100, 6],
    [10.0, 92.5, 7],
    [11.999, 92.5, 7],
    [12.0, 85, 8],
    [14.999, 85, 8],
    [15.0, 70, 9],
    [22.499, 70, 9],
    [22.5, 65, 10],
    [29.999, 65, 10],
    [30.0, 60, 11],
    [34.999, 60, 11],
    [35.0, 55, 12],
    [49.999, 55, 12],
    [50.0, 50, 13],
    [120.0, 50, 13],
  ];
  for (const [pcf, expectedClass, expectedSub] of cases) {
    const tier = lookupDensityTier(pcf);
    assert.ok(tier, `Expected tier for ${pcf} PCF`);
    assert.equal(tier.freightClass, expectedClass, `PCF ${pcf} class mismatch`);
    assert.equal(tier.subNumber, expectedSub, `PCF ${pcf} sub mismatch`);
  }
});

test("3. lookupDensityTier returns null for zero, negative, or non-finite inputs", () => {
  assert.equal(lookupDensityTier(0), null);
  assert.equal(lookupDensityTier(-5), null);
  assert.equal(lookupDensityTier(Number.NaN), null);
  assert.equal(lookupDensityTier(Number.POSITIVE_INFINITY), null);
});

test("4. calculateFreightClass computes exact PCF & class for standard 48x40x48 pallets", () => {
  // 2 pallets of 48x40x48 in = 53.3333 cu ft * 2 = 106.6667 cu ft; 1270 lb -> 11.91 PCF -> Class 92.5
  const res = calculateFreightClass({
    lengthIn: 48,
    widthIn: 40,
    heightIn: 48,
    weightLb: 1270,
    pieces: 2,
  });
  assert.equal(res.unitCubicFeet, 53.33);
  assert.equal(res.totalCubicFeet, 106.67);
  assert.equal(res.densityPcf, 11.91);
  assert.equal(res.freightClass, 92.5);
  assert.equal(res.subNumber, 7);
  assert.ok(res.boundaryAlert, "Expected boundary alert near 12.0 PCF cutoff");
  assert.equal(res.boundaryAlert.boundaryPcf, 12);
  assert.equal(res.boundaryAlert.direction, "below");
});

test("5. calculateFreightClass handles Docket 2025-1 split tiers (Class 60 / 55 / 50)", () => {
  // 48x40x36 in = 40 cu ft exactly
  const c60 = calculateFreightClass({ lengthIn: 48, widthIn: 40, heightIn: 36, weightLb: 1280 }); // 32.0 PCF
  const c55 = calculateFreightClass({ lengthIn: 48, widthIn: 40, heightIn: 36, weightLb: 1600 }); // 40.0 PCF
  const c50 = calculateFreightClass({ lengthIn: 48, widthIn: 40, heightIn: 36, weightLb: 2000 }); // 50.0 PCF
  assert.equal(c60.freightClass, 60);
  assert.equal(c60.changedIn2025, true);
  assert.equal(c55.freightClass, 55);
  assert.equal(c55.changedIn2025, true);
  assert.equal(c50.freightClass, 50);
  assert.equal(c50.changedIn2025, true);
});

test("6. calculateFreightClass converts metric cm/kg accurately", () => {
  // 121.92 x 101.6 x 91.44 cm == 48 x 40 x 36 in == 40 cu ft; 680.3885 kg ~= 1500 lb -> 37.5 PCF -> Class 55
  const res = calculateFreightClass({
    length: 121.92,
    width: 101.6,
    height: 91.44,
    weight: 680.388555,
    pieces: 1,
    dimensionUnit: "cm",
    weightUnit: "kg",
  });
  assert.equal(res.totalCubicFeet, 40);
  assert.equal(res.weightLb, 1500);
  assert.equal(res.densityPcf, 37.5);
  assert.equal(res.freightClass, 55);
});

test("7. calculateFreightClass rejects invalid dimensions, weight, or non-integer pieces", () => {
  assert.throws(
    () => calculateFreightClass({ lengthIn: 0, widthIn: 40, heightIn: 48, weightLb: 500 }),
    RangeError
  );
  assert.throws(
    () => calculateFreightClass({ lengthIn: 48, widthIn: 40, heightIn: 48, weightLb: -10 }),
    RangeError
  );
  assert.throws(
    () =>
      calculateFreightClass({ lengthIn: 48, widthIn: 40, heightIn: 48, weightLb: 500, pieces: 1.5 }),
    RangeError
  );
});

test("8. calculateMultiPalletFreightClass aggregates mixed pallet lines accurately", () => {
  const summary = calculateMultiPalletFreightClass([
    { lengthIn: 48, widthIn: 40, heightIn: 48, weightLb: 1270, pieces: 2 },
    { lengthIn: 48, widthIn: 40, heightIn: 36, weightLb: 640, pieces: 1 },
  ]);
  // Total vol = 106.6667 + 40 = 146.6667 cu ft; total wt = 1910 lb; density = 13.02 PCF -> Class 85
  assert.equal(summary.totalPieces, 3);
  assert.equal(summary.totalWeightLb, 1910);
  assert.equal(summary.totalCubicFeet, 146.67);
  assert.equal(summary.combinedDensityPcf, 13.02);
  assert.equal(summary.combinedFreightClass, 85);
});

test("9. evaluateBoundaryAlert flags values within +-0.35 PCF and stays null outside", () => {
  const alertAbove = evaluateBoundaryAlert(15.2);
  assert.ok(alertAbove);
  assert.equal(alertAbove.boundaryPcf, 15);
  assert.equal(alertAbove.direction, "above");
  assert.equal(alertAbove.currentClass, 70);
  assert.equal(alertAbove.adjacentClass, 85);

  assert.equal(evaluateBoundaryAlert(18.0), null);
});

test("10. computeGs1CheckDigit computes standard GS1 Mod-10 check digits", () => {
  // 16-digit VICS base: weighted sum from right (alternating 3,1) = 17 -> check digit 3
  assert.equal(computeGs1CheckDigit("0400001000001001"), "3");
  // Standard GS1 GTIN-12/UPC-A vector: 03600029145 -> check digit 2
  assert.equal(computeGs1CheckDigit("03600029145"), "2");
  // Exact multiple of 10 sum -> check digit "0"
  assert.equal(computeGs1CheckDigit("0000000000000000"), "0");
});

test("11. buildVicsBolNumber builds valid 17-digit VICS numbers for 6-9 digit GS1 prefixes", () => {
  for (const prefix of ["040001", "0400001", "04000001", "040000001"]) {
    const built = buildVicsBolNumber(prefix, "1001");
    assert.equal(built.vicsBolNumber.length, 17);
    assert.equal(built.base16.length, 16);
    assert.equal(isValidVicsBol17(built.vicsBolNumber), true);
  }
  const canonical = buildVicsBolNumber("0400001", "1001");
  assert.equal(canonical.vicsBolNumber, "04000010000010013");
});

test("12. buildVicsBolNumber rejects invalid prefix length or overflowing serial", () => {
  assert.throws(() => buildVicsBolNumber("12345", "1"), /6 to 9 digits/);
  assert.throws(() => buildVicsBolNumber("1234567890", "1"), /6 to 9 digits/);
  assert.throws(() => buildVicsBolNumber("040000001", "12345678"), /at most 7 digits/);
});

test("13. isValidVicsBol17 & validateVicsBol17 catch tampered check digits and bad lengths", () => {
  assert.equal(isValidVicsBol17("04000010000010013"), true);
  assert.equal(isValidVicsBol17("04000010000010019"), false);
  assert.equal(isValidVicsBol17("0400001000001001"), false);
  assert.equal(isValidVicsBol17("0400001000001001A"), false);

  const badCheck = validateVicsBol17("04000010000010019");
  assert.equal(badCheck.valid, false);
  assert.equal(badCheck.expectedCheckDigit, "3");
  assert.equal(badCheck.actualCheckDigit, "9");
});

test("14. validateBolShipment passes a complete, valid VICS LTL shipment", () => {
  const doc = makeValidShipment({ bolNumber: "04000010000010013" });
  const res = validateBolShipment(doc, { requireVics17: true });
  assert.equal(res.valid, true);
  assert.equal(res.errors.length, 0);
  assert.equal(res.totals.totalPieces, 2);
  assert.equal(res.totals.totalWeight, 1400);
});

test("15. validateBolShipment blocks missing shipper/consignee fields and non-ASCII BOL#", () => {
  const doc = makeValidShipment({
    bolNumber: "BOL-2026-™",
    shipper: { name: "", address1: "", city: "Chicago", state: "IL", zip: "60609" },
    consignee: { name: "Receiver", address1: "1 Main", city: "", state: "", zip: "" },
  });
  const res = validateBolShipment(doc);
  assert.equal(res.valid, false);
  const codes = new Set(res.errors.map((e) => e.code));
  assert.ok(codes.has("INVALID_BARCODE_NON_ASCII"));
  assert.ok(codes.has("MISSING_SHIPPER_NAME"));
  assert.ok(codes.has("MISSING_SHIPPER_ADDRESS"));
  assert.ok(codes.has("MISSING_CONSIGNEE_CITY"));
  assert.ok(codes.has("MISSING_CONSIGNEE_STATE"));
  assert.ok(codes.has("MISSING_CONSIGNEE_ZIP"));
});

test("16. validateBolShipment enforces DOT 49 CFR Hazmat UN# and 24-hour emergency phone", () => {
  const missingBoth = makeValidShipment({
    lineItems: [
      {
        pieces: 1,
        commodityDescription: "Flammable Coating Paint",
        freightClass: "65",
        weight: 500,
        isHazmat: true,
        hazmatUnNumber: "",
      },
    ],
    declaredTotalPieces: 1,
    declaredTotalWeight: 500,
    hazmatEmergencyPhone: "",
  });
  const resFail = validateBolShipment(missingBoth);
  assert.equal(resFail.valid, false);
  const codes = new Set(resFail.errors.map((e) => e.code));
  assert.ok(codes.has("MISSING_HAZMAT_UN"));
  assert.ok(codes.has("MISSING_HAZMAT_PHONE"));

  const completeHazmat = makeValidShipment({
    lineItems: [
      {
        pieces: 1,
        commodityDescription: "UN1263, Paint, 3, PG II",
        freightClass: "65",
        weight: 500,
        isHazmat: true,
        hazmatUnNumber: "UN1263",
      },
    ],
    declaredTotalPieces: 1,
    declaredTotalWeight: 500,
    hazmatEmergencyPhone: "1-800-424-9300",
  });
  const resOk = validateBolShipment(completeHazmat);
  assert.equal(resOk.valid, true);
  assert.equal(resOk.totals.hasHazmat, true);
});

test("17. validateBolShipment blocks Blind BOL origin shipper leak in special instructions", () => {
  const blindLeak = makeValidShipment({
    blindShipment: true,
    freightChargeTerms: "third_party",
    thirdParty: {
      name: "Broker Billing Co",
      address1: "500 Broker Way",
      city: "Atlanta",
      state: "GA",
      zip: "30301",
    },
    specialInstructions: "Return damaged freight to Midwest Hardware Supply LLC.",
  });
  const res = validateBolShipment(blindLeak);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === "BLIND_ORIGIN_LEAK_IN_NOTES"));
});

test("18. validateBolShipment catches declared total weight & pieces mismatch and invalid freight class", () => {
  const badTotals = makeValidShipment({
    lineItems: [
      {
        pieces: 2,
        commodityDescription: "Machine Parts",
        freightClass: "88",
        weight: 950,
        isHazmat: false,
      },
    ],
    declaredTotalPieces: 3,
    declaredTotalWeight: 1000,
  });
  const res = validateBolShipment(badTotals);
  assert.equal(res.valid, false);
  const codes = new Set(res.errors.map((e) => e.code));
  assert.ok(codes.has("INVALID_FREIGHT_CLASS"));
  assert.ok(codes.has("PIECES_SUM_MISMATCH"));
  assert.ok(codes.has("WEIGHT_SUM_MISMATCH"));
});

test("19. CLI bin/ltl-check.mjs runs class, vics-build, and vics-verify end-to-end", () => {
  const classOut = JSON.parse(
    execFileSync(
      process.execPath,
      [CLI_PATH, "class", "--length", "48", "--width", "40", "--height", "36", "--weight", "1600", "--json"],
      { encoding: "utf8" }
    )
  );
  assert.equal(classOut.densityPcf, 40);
  assert.equal(classOut.freightClass, 55);

  const builtOut = JSON.parse(
    execFileSync(
      process.execPath,
      [CLI_PATH, "vics-build", "--prefix", "0400001", "--serial", "1001", "--json"],
      { encoding: "utf8" }
    )
  );
  assert.equal(builtOut.vicsBolNumber, "04000010000010013");

  const verifyOut = JSON.parse(
    execFileSync(
      process.execPath,
      [CLI_PATH, "vics-verify", builtOut.vicsBolNumber, "--json"],
      { encoding: "utf8" }
    )
  );
  assert.equal(verifyOut.valid, true);
});

test("20. CLI --help examples pass validateVicsBol17 and exit 0", () => {
  const helpText = execFileSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" });
  const exampleLines = helpText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("ltl-check ") && !line.includes("<"));

  assert.ok(exampleLines.length >= 3, "Expected at least 3 runnable CLI help examples");

  let verifiedVicsExample = false;
  for (const line of exampleLines) {
    const args = line.split(/\s+/).slice(1);
    if (args[0] === "vics-verify") {
      const check = validateVicsBol17(args[1]);
      assert.equal(check.valid, true, `CLI help VICS BOL example "${args[1]}" must pass validateVicsBol17`);
      assert.equal(isValidVicsBol17(args[1]), true);
      verifiedVicsExample = true;
    }
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], { encoding: "utf8" });
    assert.ok(stdout.trim().length > 0, `Expected non-empty output for "${line}"`);
  }
  assert.equal(verifiedVicsExample, true, "Expected a vics-verify example in CLI --help");
});
