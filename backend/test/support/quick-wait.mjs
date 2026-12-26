// Preload for a spawned script whose test is not about its pause: the wait ends at once, and the length asked for
// is printed so the test can still check it. post-deploy.mjs waits 60 s, about a third of a 165 s CI test step (2026-12-26).
import timers from "node:timers/promises";
import { syncBuiltinESMExports } from "node:module";

timers.setTimeout = async (milliseconds, value) => {
  console.log(`waited ${milliseconds} ms`);
  return value;
};
syncBuiltinESMExports();
