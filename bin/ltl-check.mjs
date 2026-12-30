#!/usr/bin/env node
import { readFileSync } from "node:fs";
import {
  DOCKET_2025_1_TIERS,
  buildVicsBolNumber,
  calculateFreightClass,
  validateBolShipment,
  validateVicsBol17,
} from "../src/index.mjs";

const USAGE = `us-ltl-freight-class-2025 (ltl-check) — Zero-dependency US LTL NMFC 2025-1 & VICS BOL CLI

Usage:
  ltl-check class --length <n> --width <n> --height <n> --weight <n> [--pieces <n>] [--dim-unit in|cm] [--weight-unit lb|kg] [--json]
  ltl-check vics-build --prefix <6-9 digits> --serial <digits> [--json]
  ltl-check vics-verify <17-digit-bol> [--json]
  ltl-check validate <shipment.json> [--vics] [--json]
  ltl-check table [--json]
  ltl-check --help

Examples:
  ltl-check class --length 48 --width 40 --height 48 --weight 1270 --pieces 2
  ltl-check vics-build --prefix 0400001 --serial 1001
  ltl-check vics-verify 04000010000010013
`;

function parseFlags(args) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else if (arg === "-h") {
      flags.help = true;
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals };
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  const { flags, positionals } = parseFlags(rest);
  const asJson = Boolean(flags.json);

  try {
    if (command === "class") {
      const result = calculateFreightClass({
        lengthIn: Number(flags.length),
        widthIn: Number(flags.width),
        heightIn: Number(flags.height),
        weightLb: Number(flags.weight),
        pieces: flags.pieces !== undefined ? Number(flags.pieces) : 1,
        dimensionUnit: flags["dim-unit"] ?? "in",
        weightUnit: flags["weight-unit"] ?? "lb",
      });

      if (asJson) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            `NMFC Docket 2025-1 Estimate: Class ${result.freightClass} (${result.subLabel})`,
            `Density:      ${result.densityPcf.toFixed(2)} PCF (${result.pcfRangeLabel} PCF)`,
            `Volume:       ${result.totalCubicFeet.toFixed(2)} cu ft (${result.unitCubicFeet.toFixed(2)} cu ft x ${result.pieces})`,
            `Total Weight: ${result.weightLb} lb`,
            result.boundaryAlert ? `Alert:        ${result.boundaryAlert.message}` : null,
            `Note:         ${result.disclaimer}`,
          ]
            .filter(Boolean)
            .join("\n") + "\n"
        );
      }
      return;
    }

    if (command === "vics-build") {
      const built = buildVicsBolNumber(flags.prefix, flags.serial ?? "1");
      if (asJson) {
        process.stdout.write(`${JSON.stringify(built, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            `VICS BOL # (17-digit): ${built.vicsBolNumber}`,
            `GS1 Prefix:            ${built.prefix}`,
            `Serial (padded):       ${built.serialPadded}`,
            `GS1 Mod-10 Check:      ${built.checkDigit}`,
          ].join("\n") + "\n"
        );
      }
      return;
    }

    if (command === "vics-verify") {
      const target = positionals[0] ?? flags.number ?? "";
      const check = validateVicsBol17(target);
      if (asJson) {
        process.stdout.write(`${JSON.stringify(check, null, 2)}\n`);
      } else if (check.valid) {
        process.stdout.write(`VALID 17-digit VICS BOL: ${check.vicsBolNumber} (check digit ${check.actualCheckDigit})\n`);
      } else {
        process.stderr.write(`INVALID VICS BOL: ${check.reason}\n`);
      }
      process.exit(check.valid ? 0 : 1);
    }

    if (command === "validate") {
      const filePath = positionals[0];
      if (!filePath) {
        throw new Error("Missing path to shipment JSON file.");
      }
      const doc = JSON.parse(readFileSync(filePath, "utf8"));
      const report = validateBolShipment(doc, { requireVics17: Boolean(flags.vics) });
      if (asJson) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(
          `BOL Validation: ${report.valid ? "PASS" : "FAIL"} (${report.errors.length} error(s), ${report.warnings.length} warning(s))\n`
        );
        for (const err of report.errors) {
          process.stderr.write(`  [ERROR] ${err.code} (${err.field}): ${err.message}\n`);
        }
        for (const warn of report.warnings) {
          process.stdout.write(`  [WARN]  ${warn.code} (${warn.field}): ${warn.message}\n`);
        }
      }
      process.exit(report.valid ? 0 : 1);
    }

    if (command === "table") {
      if (asJson) {
        process.stdout.write(`${JSON.stringify(DOCKET_2025_1_TIERS, null, 2)}\n`);
      } else {
        process.stdout.write("Sub    | Density Range (PCF)   | Class | 2025-1 Split\n");
        process.stdout.write("-------+-----------------------+-------+-------------\n");
        for (const t of DOCKET_2025_1_TIERS) {
          const sub = t.subLabel.padEnd(6);
          const range = t.pcfRangeLabel.padEnd(21);
          const cls = String(t.freightClass).padEnd(5);
          const split = t.changedIn2025 ? "Yes (new)" : "-";
          process.stdout.write(`${sub} | ${range} | ${cls} | ${split}\n`);
        }
      }
      return;
    }

    throw new Error(`Unknown command "${command}". Run "ltl-check --help" for usage.`);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }
}

main();
