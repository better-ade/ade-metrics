// The v1 check (story A57b): ade's day, exactly as ade-cli story A57 sends it. Anything else is refused whole.
const DAY_KEYS = "ade,day,hubs,install,os,usage,v";
const USE_KEYS = "cache_read,cache_write,hub,input,model,output";
const OS = ["macos", "linux"];   // the values ade sends
const MAX_HUBS = 1000, MAX_USAGE = 200, MAX_COUNT = 1e12;   // a SUM overflows only past 9 million rows at the cap
export const INSTALL = /^[0-9a-f]{32}$/;
const HUB = /^[0-9a-f]{16}$/;
export const VERSION = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/;
const MODEL = /^(?:claude-[a-z0-9.-]{1,40}|other)$/;
const DAY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

export const only = (o, keys) => o !== null && typeof o === "object" && !Array.isArray(o) && Object.keys(o).sort().join() === keys;
export const text = (re, s) => typeof s === "string" && re.test(s);
const count = (n) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_COUNT;

export function isDay(s) {   // a real calendar day
  const m = typeof s === "string" && DAY.exec(s);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
}

const isUse = (u) => only(u, USE_KEYS) && text(HUB, u.hub) && text(MODEL, u.model)
  && count(u.input) && count(u.output) && count(u.cache_write) && count(u.cache_read);

export function isV1(d) {
  return only(d, DAY_KEYS) && d.v === 1 && text(INSTALL, d.install) && text(VERSION, d.ade) && OS.includes(d.os)
    && isDay(d.day) && Number.isInteger(d.hubs) && d.hubs >= 0 && d.hubs <= MAX_HUBS
    && Array.isArray(d.usage) && d.usage.length <= MAX_USAGE && d.usage.every(isUse)
    && new Set(d.usage.map((u) => `${u.hub} ${u.model}`)).size === d.usage.length;   // a hub and model once
}
