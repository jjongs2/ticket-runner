#!/usr/bin/env node
// The Check recorder a code Stage runs the Checks through (src/adapters/check-recorder.ts).
// TypeScript too, compiled on the way in as the CLI is.
import { register } from "tsx/esm/api";

register();
const { main } = await import(new URL("../src/adapters/check-recorder.ts", import.meta.url).href);
process.exitCode = await main(process.argv.slice(2));
