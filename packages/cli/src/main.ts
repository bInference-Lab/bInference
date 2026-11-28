#!/usr/bin/env -S node --disable-sigusr1
import process from "node:process";
import { fileURLToPath } from "node:url";
import { programFolders, readSystemFacts, readTextFile } from "@binference/platform";
import { botApiOrigin } from "@binference/telegram";
import { z } from "zod";
import { runCli } from "./program/run-cli.js";
import { createSystemClock } from "./runtime/system-clock.js";
import { createSystemHttp } from "./runtime/system-http.js";
import { createSystemRandom } from "./runtime/system-random.js";
import { createTerminalPrompter } from "./term/terminal-prompter.js";

// In the Docker image a command run as root, such as `docker exec` into the engine's container or
// its health check, drops to the image's own user before it does anything (decision 0344), so no
// file in the state folder is ever made by root.
const imageUser = Number(process.env["BINFERENCE_IMAGE_USER"] ?? Number.NaN);
if (process.getuid?.() === 0 && Number.isSafeInteger(imageUser) && imageUser > 0) {
  process.setgroups?.([]);
  process.setgid?.(imageUser);
  process.setuid?.(imageUser);
}

// The background service runs this file again with the same Node and Node options.
const entry = {
  node: process.execPath,
  nodeOptions: process.execArgv,
  script: fileURLToPath(import.meta.url),
};
// The package's own manifest sits one folder up from both src/ and dist/.
const manifest = fileURLToPath(new URL("../package.json", import.meta.url));
const read = await readTextFile(manifest, AbortSignal.timeout(5_000));
const version = read.ok
  ? z.object({ version: z.string() }).parse(JSON.parse(read.value)).version
  : "unknown";

// The console's build, which the engine serves; it is missing until the console is built.
const consoleIndex = import.meta.resolve("@binference/console/dist/index.html");
const consoleFolder = fileURLToPath(new URL(".", consoleIndex));

// The Bot API holds long polls, so its requests each get a connection of their own.
const http = createSystemHttp({ version, longPollOrigins: [botApiOrigin] });
// A person answers questions only when both ends of the terminal are one.
const hasTerminal = process.stdin.isTTY && process.stdout.isTTY;
// The terminal `binference chat` runs in: raw keys from standard input, its size from the output.
const chatTerminal = {
  input: process.stdin,
  output: process.stdout,
  enterRawMode: () => process.stdin.setRawMode(true),
  leaveRawMode: () => process.stdin.setRawMode(false),
  size: () => ({ columns: process.stdout.columns, rows: process.stdout.rows }),
  onResize: (listener: () => void) => {
    process.stdout.on("resize", listener);
    return () => {
      process.stdout.off("resize", listener);
    };
  },
};
process.exitCode = await runCli({
  argv: process.argv.slice(2),
  env: process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  clock: createSystemClock(),
  random: createSystemRandom(),
  http,
  download: http,
  outbound: http,
  ...(hasTerminal
    ? {
        prompter: createTerminalPrompter({ input: process.stdin, output: process.stdout }),
        chatTerminal,
      }
    : {}),
  signals: process,
  version,
  system: readSystemFacts(),
  // Store workers run with this process's Node options, such as a TypeScript loader.
  workerExecArgv: process.execArgv,
  entry,
  programFolders: programFolders(),
  consoleFolder,
  mcpStdio: { input: process.stdin, output: process.stdout },
});
await http.close();
