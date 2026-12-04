import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const reportPath = process.argv[2];
if (!reportPath) {
  throw new Error("Provide the ZAP JSON report path.");
}

const report = JSON.parse(readFileSync(resolve(reportPath), "utf8"));
if (!Array.isArray(report.site)) {
  throw new Error("ZAP report is missing its site list.");
}

const alerts = report.site.flatMap((site) => {
  if (
    typeof site !== "object" ||
    site === null ||
    !Array.isArray(site.alerts)
  ) {
    throw new Error("ZAP report contains an invalid site entry.");
  }
  return site.alerts;
});

const highRisk = alerts.filter((alert) => {
  if (
    typeof alert !== "object" ||
    alert === null ||
    !/^\d+$/.test(String(alert.riskcode))
  ) {
    throw new Error("ZAP report contains an invalid alert risk code.");
  }
  return Number(alert.riskcode) >= 3;
});

console.log(
  `ZAP alerts: ${alerts.length}; high-risk alerts: ${highRisk.length}.`,
);
if (highRisk.length > 0) {
  const summary = highRisk
    .map(
      (alert) =>
        `${alert.name ?? "Unnamed alert"} [${alert.pluginid ?? "unknown"}]`,
    )
    .join("; ");
  throw new Error(`ZAP high-risk findings: ${summary}`);
}
