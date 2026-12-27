/**
 * The outbox consumers (ARCHITECTURE §6.5), as plain functions over a database
 * handle and a few injected effects, so the worker and the API's integration
 * tests run the same code. The worker only wires them to BullMQ queues.
 */
export * from "./access.js";
export * from "./deliveries.js";
export * from "./email.js";
export * from "./envelope.js";
export * from "./inbox.js";
export * from "./digest.js";
