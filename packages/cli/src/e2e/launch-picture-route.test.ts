import { join } from "node:path";
import {
  createFakeChainDefinition,
  createFakeLaunchpad,
  createFakeLauncher,
  createFakeVenue,
} from "@binference/chain/testing";
import { BinferenceError, type Http, type HttpRequest } from "@binference/core";
import { testNowMs } from "@binference/engine/testing";
import { createPlatform, writePrivateFile } from "@binference/platform";
import { afterEach, expect, it } from "vitest";
import { skeletonCompositions } from "../compose/test-skeleton.js";
import { runCli } from "../program/run-cli.js";
import type { OutboundSwitch } from "../runtime/system-http.js";
import { type ServedSkeleton, serveSkeleton } from "./skeleton-machine.js";
import { createTestMachines, hostWith, writeTestConfig } from "./test-host.js";

const machines = createTestMachines();
const served: ServedSkeleton[] = [];
const writing = { permissions: createPlatform().permissions, signal: new AbortController().signal };

afterEach(async () => {
  await Promise.all(served.splice(0).map(async (skeleton) => skeleton.close()));
  await machines.removeAll();
});

// A 1x1 PNG, a picture the command takes.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

// The system's HTTP as it runs: it refuses every request until the command puts a route in force,
// then answers the picture's upload to the engine's listener.
function routedHttp(): {
  readonly http: Http;
  readonly outbound: OutboundSwitch;
  readonly sent: HttpRequest[];
} {
  const state = { routed: false };
  const sent: HttpRequest[] = [];
  const http: Http = {
    request: async (request) => {
      if (!state.routed) {
        throw new BinferenceError({ code: "http.no_route", message: "No route is in force." });
      }
      sent.push(request);
      // The engine's listener answers an upload 201 with its id (protocol spec, section 2.1).
      return Promise.resolve({ status: 201, headers: {}, body: '{"upload":"upl_test"}' });
    },
  };
  const outbound: OutboundSwitch = {
    use: () => {
      state.routed = true;
    },
    openSocket: () => {
      throw new BinferenceError({ code: "http.unreachable", message: "Tests reach no service." });
    },
  };
  return { http, outbound, sent };
}

// The fake chain with the fake launchpad's router in its registry, as the launch tests set it up.
function fakeChainWithCurve(): ReturnType<typeof createFakeChainDefinition> {
  const fake = createFakeChainDefinition();
  const [router] = fake.contracts;
  const curve = Object.assign({}, router, { venue: "fake-curve", address: "0x0000000d" });
  return { ...fake, contracts: [...fake.contracts, curve] };
}

// The first composition the skeleton tests run: the self-hosted one.
function selfHostedComposition(): (typeof skeletonCompositions)[number] {
  const [composition] = skeletonCompositions;
  if (composition === undefined) {
    throw new Error("The skeleton tests name no composition.");
  }
  return composition;
}

it(
  "puts a route in force before it uploads a launch's picture to the engine",
  { timeout: 60_000 },
  async () => {
    const composition = selfHostedComposition();
    const machine = await machines.create(testNowMs);
    // A launchpad that uploads the picture, as Flap and four.meme do.
    const launcher = createFakeLauncher();
    const venues = [createFakeVenue(), createFakeLaunchpad({ onCurve: [], launcher })];
    const skeletonOptions = {
      fakeChain: fakeChainWithCurve(),
      venues,
      readTokenCode: async () => Promise.resolve(false),
    };
    served.push(await serveSkeleton(machine, composition, skeletonOptions));
    await writeTestConfig(machine.folder);
    const file = join(machine.folder, "picture.png");
    await writePrivateFile(file, png, writing);
    const parts = routedHttp();
    const argv = ["launch", "--venue", "fake-curve", "--name", "Moon", "--symbol", "MOON"];
    const host = hostWith(machine, [...argv, "--pair", "TKN", "--picture", file, "--json"], {
      env: {},
      parts: { http: parts.http, outbound: parts.outbound },
    });
    await runCli(host);
    expect(host.stderr()).not.toContain("http.no_route");
    // The engine took the picture, so the command never answers that it did not.
    expect(host.stdout()).not.toContain("cli.bad_value");
    const posted = parts.sent.map((request) => [request.method, new URL(request.url).hostname]);
    expect(posted).toStrictEqual([["POST", "127.0.0.1"]]);
  },
);
