import { describe, setDefaultTimeout } from "bun:test";
import { testMassesBeneath } from "./test-mass-sides.ts";

// Building both drawings and following the sightlines can take several seconds on a busy machine.
setDefaultTimeout(60_000);

describe("masses that end partway along walls that rise to the roof are closed", () => {
  testMassesBeneath("a pyramid", "a cone");
});
