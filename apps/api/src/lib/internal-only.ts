/**
 * Routes for the containers beside this one. The proxy turns `/internal` away from visitors, and
 * this holds should it ever stop: a visitor's request comes through a proxy, which says so in its
 * headers, or straight from an address that is not a private one.
 */
import { BlockList, isIPv6 } from "node:net";
import type { onRequestHookHandler } from "fastify";

const nearby = new BlockList();
nearby.addSubnet("127.0.0.0", 8);
nearby.addSubnet("10.0.0.0", 8);
nearby.addSubnet("172.16.0.0", 12);
nearby.addSubnet("192.168.0.0", 16);
nearby.addAddress("::1", "ipv6");
nearby.addSubnet("fc00::", 7, "ipv6");

const PASSED_ON = ["forwarded", "via", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip"];

/** Not `request.ip`, which is what the headers say. */
const isNearby = (address: string | undefined) => {
  if (!address) return false;
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, "");
  return nearby.check(plain, isIPv6(plain) ? "ipv6" : "ipv4");
};

/** Anybody else is told what a path that does not exist tells them. */
export const internalOnly: onRequestHookHandler = (request, reply, done) => {
  if (!isNearby(request.raw.socket.remoteAddress) || PASSED_ON.some((name) => request.headers[name] !== undefined)) {
    reply.callNotFound();
    return;
  }
  done();
};
