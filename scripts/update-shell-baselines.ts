import "./generate-validators.ts";

const { formatShellBaselines, ordinaryShellCases } =
  await import("../src/layout/test-shell-baselines.ts");
const output = formatShellBaselines(await ordinaryShellCases());
if (process.argv.includes("--stdout")) process.stdout.write(output);
else
  await Bun.write(
    new URL("../src/layout/ordinary-shell-baselines.txt", import.meta.url),
    output,
  );
