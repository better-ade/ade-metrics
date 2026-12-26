// The ping check: one product's day of content-free counts (.ade/context/collector-ping.md). Anything else is refused
// whole. A count key that is not on its app's list is refused, so a sender can't add a name, a path or any text.
import { INSTALL, VERSION, isDay, only, text } from "./v1.js";

const PING_KEYS = "app,arch,counts,day,install,os,os_version,v,version";
const METRICS = {
  terminal: ["launches", "active_minutes", "terminals_opened", "splits", "files_opened", "agent_sessions"],
  computer: ["computers_created", "computers_started", "computers_running", "opens", "shells", "stops"],
  brain: ["hubs", "project_folders", "ops_folders", "focus_sessions", "agent_runs", "tickets"],
};
const OS = ["macos", "linux", "windows"], ARCH = ["x86_64", "arm64", "other"];
const OS_VERSION = /^[0-9]{1,4}(?:\.[0-9]{1,4})?$/;
const MAX_COUNT = 1e6;

const isCounts = (c, keys) => c !== null && typeof c === "object" && !Array.isArray(c)
  && Object.entries(c).every(([key, n]) => keys.includes(key) && Number.isInteger(n) && n >= 0 && n <= MAX_COUNT);

export function isPing(d) {
  return only(d, PING_KEYS) && d.v === 1 && text(INSTALL, d.install)
    && typeof d.app === "string" && Object.hasOwn(METRICS, d.app) && text(VERSION, d.version) && OS.includes(d.os)
    && text(OS_VERSION, d.os_version) && ARCH.includes(d.arch) && isDay(d.day) && isCounts(d.counts, METRICS[d.app]);
}
