// Run on the Unraid host. Defaults to a read-only preview; --apply installs the schedule.
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const root = "/boot/config/plugins/user.scripts";
const deep = process.argv.includes("--deep");
const name = deep ? "Media_Fidelity_Deep_Audit" : "Media_Fidelity_Quick_Audit";
const frequency = deep ? "7,37 * * * *" : "*/15 * * * *";
const script = `${root}/scripts/${name}/script`;
const runner = "/mnt/user/appdata/tdarr/logs/media-codec-dashboard-quality-audit/run-unraid-scheduled-audit.sh";
if (!fs.existsSync(runner)) throw new Error("Install the audit runner first");
const schedulePath = `${root}/schedule.json`;
const cronPath = `${root}/customSchedule.cron`;
const schedule = JSON.parse(fs.readFileSync(schedulePath, "utf8"));
const cron = fs.readFileSync(cronPath, "utf8");
if (!schedule || Array.isArray(schedule) || typeof schedule !== "object") throw new Error("Unknown User Scripts schedule structure");
if (!process.argv.includes("--apply")) {
  console.log(`Preview: install ${name} (${frequency}). Use --apply to back up and update User Scripts configuration.`);
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
for (const file of [schedulePath, cronPath, script]) {
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.before-${stamp}`);
}
fs.mkdirSync(`${root}/scripts/${name}`, { recursive: true });
const command = deep
  ? `MEDIA_FIDELITY_DEEP_MIN_PRIORITY=50 MEDIA_FIDELITY_DEEP_PRIORITY_LIMIT=24 MEDIA_FIDELITY_AV1_HEALTH_LIMIT=8 exec sh ${runner} deep`
  : `exec sh ${runner} quick`;
fs.writeFileSync(script, `#!/bin/sh\n# Read-only source audit.\n${command}\n`, { mode: 0o700 });
schedule[script] = { script, frequency: "custom", id: `schedule${name}`, custom: frequency };
fs.writeFileSync(schedulePath, JSON.stringify(schedule, null, 2) + "\n");
const lines = cron.split("\n").filter(line => !line.includes(script));
lines.push(`${frequency} /usr/local/emhttp/plugins/user.scripts/startCustom.php ${script} > /dev/null 2>&1`);
fs.writeFileSync(cronPath, lines.join("\n") + "\n");
execFileSync("/usr/local/sbin/update_cron");
console.log(`${name} scheduled (${frequency}); prior configuration backed up.`);
