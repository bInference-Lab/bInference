// oxlint-disable-next-line eslint/no-restricted-imports -- a proxy on the loopback for tests: no outbound request
import { createServer as createHttpServer } from "node:http";
import { createSecureServer, type Http2SecureServer } from "node:http2";
import { createServer, type Server, type Socket, connect as connectTo } from "node:net";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { createSecret, directRoute, outboundRouteOf } from "@binference/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCertificate } from "../fakes/test-certificates.js";
import { createOutboundPools, type OutboundPools } from "./outbound-pools.js";

const nowMs = Date.now();
const authority = makeTestCertificate({ name: "test authority", nowMs, isAuthority: true });
const serverCert = makeTestCertificate({
  name: "chat api",
  nowMs,
  ipAddresses: ["127.0.0.1"],
  dnsNames: ["chat.example.test"],
  issuer: authority,
});
const systemAuthorities = getCACertificates("default");
const ignore = (): void => undefined;

interface Relayed {
  /** Connections the relay took so far. */
  readonly connections: () => number;
  /** From now on, every byte of the connections open now is dropped both ways, as a dead path does. */
  readonly silenceOpen: () => void;
}

// A TCP relay in front of the server, so a test can cut a connection's path without closing it.
function relayTo(port: number, relay: Server): Relayed {
  const state = { connections: 0, silentUpTo: 0 };
  relay.on("connection", (client) => {
    state.connections += 1;
    const number = state.connections;
    const upstream = connectTo(port, "127.0.0.1");
    const isLive = (): boolean => number > state.silentUpTo;
    client.on("data", (chunk: Buffer) => isLive() && upstream.write(chunk));
    upstream.on("data", (chunk: Buffer) => isLive() && client.write(chunk));
    client.on("error", ignore);
    upstream.on("error", ignore);
    client.on("close", () => upstream.destroy());
  });
  return {
    connections: () => state.connections,
    silenceOpen: () => {
      state.silentUpTo = state.connections;
    },
  };
}

// A promise and the call that settles it, for a request the server is waiting to see.
function arrival(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  const settle = { resolve: ignore };
  const promise = new Promise<void>((resolve) => {
    settle.resolve = resolve;
  });
  return { promise, resolve: () => settle.resolve() };
}

// A proxy that tunnels every CONNECT to the server on the loopback, whatever host it names.
function tunnelTo(port: number): ReturnType<typeof createHttpServer> {
  const proxy = createHttpServer();
  proxy.on("connect", (_request, client: Socket) => {
    const upstream = connectTo(port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(client);
      client.pipe(upstream);
    });
    client.on("error", ignore);
    upstream.on("error", ignore);
  });
  return proxy;
}

async function listen(
  server: Server | Http2SecureServer | ReturnType<typeof createHttpServer>,
): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
}

// The HTTP version the server saw a request arrive in.
async function versionAt(pools: OutboundPools, url: string): Promise<string> {
  const answer = await pools.send(
    { method: "GET", url, signal: new AbortController().signal },
    "t",
  );
  const chunks: Uint8Array[] = [];
  for await (const chunk of answer.body) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

describe("outbound pools for an origin that holds long polls", () => {
  const server = createSecureServer({
    cert: serverCert.cert,
    key: serverCert.key,
    allowHTTP1: true,
  });
  const relay = createServer();
  const opened: OutboundPools[] = [];
  let relayed: Relayed | undefined;
  let origin = "";
  let serverPort = 0;
  const open = (options: Omit<Parameters<typeof createOutboundPools>[0], "lookup">) => {
    const pools = createOutboundPools({ lookup: ignore, ...options });
    opened.push(pools);
    return pools;
  };
  const held = arrival();

  beforeAll(async () => {
    setDefaultCACertificates([...systemAuthorities, authority.cert]);
    server.on("request", (incoming, outgoing) => {
      if (incoming.url === "/hold") {
        relayed?.silenceOpen();
        held.resolve();
        return;
      }
      outgoing.end(incoming.url === "/version" ? incoming.httpVersion : "ok");
    });
    serverPort = await listen(server);
    relayed = relayTo(serverPort, relay);
    origin = `https://127.0.0.1:${String(await listen(relay))}`;
  });

  afterAll(async () => {
    await Promise.all(opened.map(async (pools) => pools.close()));
    relay.close();
    server.close();
    setDefaultCACertificates([...systemAuthorities]);
  });

  it(
    "answers the next request on a new connection when the path of one under way goes dead",
    { timeout: 10_000 },
    async () => {
      const pools = open({ route: directRoute, longPollOrigins: [origin] });
      const giveUp = new AbortController();
      const holding = pools.send(
        { method: "GET", url: `${origin}/hold`, signal: giveUp.signal },
        "t",
      );
      await held.promise;
      giveUp.abort(new Error("given up by the test"));
      await expect(holding).rejects.toThrow("given up by the test");
      const answer = await pools.send(
        { method: "GET", url: `${origin}/ok`, signal: new AbortController().signal },
        "t",
      );
      expect(answer.status).toBe(200);
      expect(relayed?.connections()).toBe(2);
    },
  );

  it("keeps a long-poll origin off HTTP/2, which any other origin speaks", async () => {
    const url = `https://127.0.0.1:${String(serverPort)}/version`;
    const listed = open({ route: directRoute, longPollOrigins: [new URL(url).origin] });
    const other = open({ route: directRoute });
    await expect(versionAt(listed, url)).resolves.toBe("1.1");
    await expect(versionAt(other, url)).resolves.toBe("2.0");
  });

  it("keeps a long-poll origin off HTTP/2 through the proxy's tunnel", async () => {
    const proxy = tunnelTo(serverPort);
    const proxyUrl = `http://127.0.0.1:${String(await listen(proxy))}`;
    const route = outboundRouteOf({ proxy: createSecret(proxyUrl), noProxy: [] });
    const target = `https://chat.example.test:${String(serverPort)}`;
    const pools = open({ route, longPollOrigins: [target] });
    await expect(versionAt(pools, `${target}/version`)).resolves.toBe("1.1");
    proxy.close();
  });
});
