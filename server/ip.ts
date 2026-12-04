import fs from 'node:fs';
import net from 'node:net';
import crypto from 'node:crypto';

const DEFAULT_SAMPLES_PER_SUBNET = 5n;
const V4_SAMPLE_THRESHOLD_PREFIX = 24;
const V6_SAMPLE_THRESHOLD_PREFIX = 48;

export function parseIpv4ToBigInt(ip: string): bigint | null {
  if (net.isIPv4(ip) === false) return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let val = 0n;
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    val = (val << 8n) | BigInt(n);
  }
  return val;
}

export function bigIntToIpv4(val: bigint): string {
  const b0 = Number((val >> 24n) & 0xffn);
  const b1 = Number((val >> 16n) & 0xffn);
  const b2 = Number((val >> 8n) & 0xffn);
  const b3 = Number(val & 0xffn);
  return `${b0}.${b1}.${b2}.${b3}`;
}

export function parseIpv6ToBigInt(ip: string): bigint | null {
  if (!net.isIPv6(ip)) return null;
  // Strip zone id if any
  const clean = ip.split('%')[0];
  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes('.')) {
        // IPv4-mapped suffix
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4ToBigInt(token);
        if (v4 === null) return null;
        groups.push(Number((v4 >> 16n) & 0xffffn));
        groups.push(Number(v4 & 0xffffn));
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };

  let groups: number[] = [];
  if (halves.length === 2) {
    const left = parseSide(halves[0]);
    const right = parseSide(halves[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const single = parseSide(halves[0]);
    if (!single || single.length !== 8) return null;
    groups = single;
  }

  let val = 0n;
  for (const g of groups) {
    val = (val << 16n) | BigInt(g);
  }
  return val;
}

export function bigIntToIpv6(val: bigint): string {
  const groups: number[] = [];
  for (let i = 7; i >= 0; i--) {
    groups.push(Number((val >> BigInt(i * 16)) & 0xffffn));
  }
  // Find longest run of zeros for :: compression
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(':');
  }
  const left = groups.slice(0, bestStart).map((g) => g.toString(16)).join(':');
  const right = groups.slice(bestStart + bestLen).map((g) => g.toString(16)).join(':');
  return `${left}::${right}`;
}

export function isValidIp(s: string): boolean {
  return net.isIP(s) !== 0;
}

export interface ParsedCidr {
  isV6: boolean;
  prefix: number;
  start: bigint;
  end: bigint;
}

export function parseCidr(s: string): ParsedCidr | null {
  const slashIdx = s.indexOf('/');
  if (slashIdx === -1) return null;
  const ipPart = s.slice(0, slashIdx).trim();
  const prefixPart = s.slice(slashIdx + 1).trim();
  if (!/^\d+$/.test(prefixPart)) return null;
  const prefix = Number(prefixPart);

  const v4 = parseIpv4ToBigInt(ipPart);
  if (v4 !== null && prefix >= 0 && prefix <= 32) {
    const fullMask = 0xffffffffn;
    const hostBits = BigInt(32 - prefix);
    if (hostBits >= 32n) {
      return { isV6: false, prefix, start: 0n, end: fullMask };
    }
    const mask = (fullMask << hostBits) & fullMask;
    const start = v4 & mask;
    const end = start | (~mask & fullMask);
    return { isV6: false, prefix, start, end };
  }

  const v6 = parseIpv6ToBigInt(ipPart);
  if (v6 !== null && prefix >= 0 && prefix <= 128) {
    const fullMask = (1n << 128n) - 1n;
    const hostBits = BigInt(128 - prefix);
    if (hostBits >= 128n) {
      return { isV6: true, prefix, start: 0n, end: fullMask };
    }
    const mask = (fullMask << hostBits) & fullMask;
    const start = v6 & mask;
    const end = start | (~mask & fullMask);
    return { isV6: true, prefix, start, end };
  }

  return null;
}

function calculateSampleCount(prefix: number, isIpv4: boolean): bigint {
  const threshold = isIpv4 ? V4_SAMPLE_THRESHOLD_PREFIX : V6_SAMPLE_THRESHOLD_PREFIX;
  const shift = Math.max(0, threshold - prefix);
  // Cap shift to avoid absurdly huge BigInt if someone enters 0.0.0.0/0
  const cappedShift = Math.min(shift, 32);
  return (1n << BigInt(cappedShift)) * DEFAULT_SAMPLES_PER_SUBNET;
}

function randomBigIntBelow(max: bigint): bigint {
  if (max <= 1n) return 0n;
  const bytes = crypto.randomBytes(16);
  let val = 0n;
  for (const b of bytes) {
    val = (val << 8n) | BigInt(b);
  }
  return val % max;
}

interface StaticSegment {
  kind: 'static';
  ips: string[];
  cursor: number;
  exhaustedNotified: boolean;
}

interface CidrSegment {
  kind: 'cidr';
  start: bigint;
  intervalSize: bigint;
  lastSize: bigint;
  totalCount: number;
  current: number;
  isV6: boolean;
  exhaustedNotified: boolean;
}

type IpSegment = StaticSegment | CidrSegment;

function nextSegmentIp(seg: IpSegment): string | null {
  if (seg.kind === 'static') {
    if (seg.cursor >= seg.ips.length) return null;
    return seg.ips[seg.cursor++];
  }
  if (seg.current >= seg.totalCount) return null;
  const idx = seg.current++;
  const intervalStart = seg.start + BigInt(idx) * seg.intervalSize;
  const actualIntervalSize = idx === seg.totalCount - 1 ? seg.lastSize : seg.intervalSize;
  const randomOffset = actualIntervalSize <= 1n ? 0n : randomBigIntBelow(actualIntervalSize);
  const ipVal = intervalStart + randomOffset;
  return seg.isV6 ? bigIntToIpv6(ipVal) : bigIntToIpv4(ipVal);
}

function resetSegment(seg: IpSegment): void {
  if (seg.kind === 'static') {
    seg.cursor = 0;
  } else {
    seg.current = 0;
  }
  seg.exhaustedNotified = false;
}

export class IpPool {
  private segments: IpSegment[];
  private cursor = 0;
  private activeCount: number;
  private _totalCount: number;

  constructor(sources: string[]) {
    const singleIps: string[] = [];
    const cidrSegments: CidrSegment[] = [];
    let total = 0;

    for (const raw of sources) {
      const s = raw.trim();
      if (!s || s.startsWith('#') || s.startsWith('//')) continue;

      let cidrPart = s;
      let customCount: bigint | null = null;
      const eqIdx = s.indexOf('=');
      if (eqIdx !== -1) {
        cidrPart = s.slice(0, eqIdx).trim();
        const countStr = s.slice(eqIdx + 1).trim();
        if (/^\d+$/.test(countStr)) {
          const parsed = BigInt(countStr);
          if (parsed > 0n) customCount = parsed;
        }
      }

      if (isValidIp(cidrPart)) {
        singleIps.push(cidrPart);
        total += 1;
      } else {
        const cidr = parseCidr(cidrPart);
        if (cidr) {
          const isSingleHost = (!cidr.isV6 && cidr.prefix === 32) || (cidr.isV6 && cidr.prefix === 128);
          if (isSingleHost) {
            singleIps.push(cidr.isV6 ? bigIntToIpv6(cidr.start) : bigIntToIpv4(cidr.start));
            total += 1;
          } else {
            const rangeSize = cidr.end - cidr.start + 1n;
            const rawCount = customCount !== null ? customCount : calculateSampleCount(cidr.prefix, !cidr.isV6);
            const sampleCount = rawCount < rangeSize ? rawCount : rangeSize;
            const intervalSize = sampleCount > 0n
              ? (rangeSize / sampleCount > 1n ? rangeSize / sampleCount : 1n)
              : 1n;
            const lastSize = sampleCount > 0n
              ? cidr.end - (cidr.start + (sampleCount - 1n) * intervalSize) + 1n
              : intervalSize;

            const countNum = Number(sampleCount > 1_000_000n ? 1_000_000n : sampleCount);
            cidrSegments.push({
              kind: 'cidr',
              start: cidr.start,
              intervalSize,
              lastSize,
              totalCount: countNum,
              current: 0,
              isV6: cidr.isV6,
              exhaustedNotified: false,
            });
            total += countNum;
          }
        }
      }
    }

    const segments: IpSegment[] = [];
    if (singleIps.length > 0) {
      segments.push({
        kind: 'static',
        ips: singleIps,
        cursor: 0,
        exhaustedNotified: false,
      });
    }
    segments.push(...cidrSegments);

    this.segments = segments;
    this.activeCount = segments.length;
    this._totalCount = total;
  }

  static fromFile(filePath: string): IpPool {
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      return new IpPool(content.split(/\r?\n/));
    } catch {
      return new IpPool([]);
    }
  }

  totalCount(): number {
    return this._totalCount;
  }

  pop(): string | null {
    if (this.segments.length === 0) return null;

    while (true) {
      if (this.activeCount === 0) {
        return null;
      }

      const startIdx = this.cursor++;
      for (let i = 0; i < this.segments.length; i++) {
        const idx = (startIdx + i) % this.segments.length;
        const segment = this.segments[idx];
        const ip = nextSegmentIp(segment);
        if (ip !== null) {
          return ip;
        }
        if (!segment.exhaustedNotified) {
          segment.exhaustedNotified = true;
          this.activeCount--;
        }
      }

      for (const seg of this.segments) {
        resetSegment(seg);
      }
      this.cursor = 0;
      this.activeCount = this.segments.length;
    }
  }
}
