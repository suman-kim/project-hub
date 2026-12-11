/**
 * 로그인 잠금 (HB-61).
 *
 * 예전에는 잠금이 하나뿐이라, 누가 일부러 5번 틀리면 나도 10분 동안 들어올 수 없었다. 바깥 주소가 열리면
 * 아무나 로그인 화면에 닿으므로 잠금을 IP마다 따로 건다. 여러 IP로 나눠 시도하는 것을 막으려고, 바깥 요청 전체에도
 * 한 시간 한도를 둔다. 이 한도에 걸려도 맥 안(127.0.0.1)에서는 그대로 들어올 수 있다.
 *
 * 메모리에만 둔다. Hub를 다시 띄우면 풀린다(드물고, 띄우는 것은 맥 주인만 할 수 있다).
 */

/** 한 IP가 연달아 틀릴 수 있는 횟수. 이만큼 틀리면 그 IP를 잠근다 */
export const MAX_TRIES = 5;
/** IP 잠금 시간. 마지막으로 틀린 뒤 이 시간이 지나면 틀린 횟수도 0부터 다시 센다 */
export const LOCK_MS = 10 * 60_000;
/** 바깥 요청 전체에서 한 시간 동안 틀릴 수 있는 횟수 */
export const EDGE_MAX_FAILS = 30;
/** 바깥 전체 한도를 세는 시간이자, 넘었을 때 바깥 로그인을 막는 시간 */
export const EDGE_WINDOW_MS = 60 * 60_000;
/** IP 기록이 이보다 많아지면 잠기지 않은 기록부터 지운다 (여러 IP로 시도해도 메모리가 늘지 않게) */
const MAX_ENTRIES = 5_000;

/** IP 하나의 틀린 기록 */
interface IpRecord {
  /** 연달아 틀린 횟수 */
  failed: number;
  /** 마지막으로 틀린 시각 (ms) */
  lastAt: number;
  /** 이 시각(ms)까지 잠김. 0이면 잠기지 않음 */
  lockedUntil: number;
}

/** 지금 로그인을 막는 잠금 */
export interface LoginLock {
  /** 'ip': 이 IP가 5번 틀림, 'edge': 바깥 요청 전체가 한 시간 한도를 넘음 */
  kind: 'ip' | 'edge';
  /** 풀리기까지 남은 시간 (ms) */
  ms: number;
}

/** 틀렸을 때 결과 */
export interface FailResult {
  /** 이번에 잠겼으면 그 잠금 */
  lock: LoginLock | null;
  /** 잠기기 전까지 남은 횟수 (이 IP 기준) */
  left: number;
}

export class LoginThrottle {
  /** IP별 틀린 기록 */
  private readonly byIp = new Map<string, IpRecord>();
  /** 바깥 요청이 틀린 시각들 (최근 EDGE_WINDOW_MS 안) */
  private edgeFails: number[] = [];
  /** 이 시각(ms)까지 바깥 로그인을 막음 */
  private edgeLockedUntil = 0;

  /** @param now 지금 시각(ms)을 주는 함수. 테스트에서 시계를 바꿔 끼운다 */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * 지금 이 IP의 로그인이 막혀 있으면 그 잠금
   * @param ip 요청한 사람의 IP
   * @param edge 바깥 요청인지
   */
  lockOf(ip: string, edge: boolean): LoginLock | null {
    const t = this.now();
    if (edge && this.edgeLockedUntil > t) return { kind: 'edge', ms: this.edgeLockedUntil - t };
    const r = this.byIp.get(ip);
    if (r && r.lockedUntil > t) return { kind: 'ip', ms: r.lockedUntil - t };
    return null;
  }

  /**
   * 틀린 로그인을 센다
   * @param ip 요청한 사람의 IP
   * @param edge 바깥 요청인지
   */
  fail(ip: string, edge: boolean): FailResult {
    const t = this.now();
    let lock: LoginLock | null = null;
    if (edge) {
      this.edgeFails = this.edgeFails.filter((at) => at > t - EDGE_WINDOW_MS);
      this.edgeFails.push(t);
      if (this.edgeFails.length >= EDGE_MAX_FAILS) {
        this.edgeFails = [];
        this.edgeLockedUntil = t + EDGE_WINDOW_MS;
        lock = { kind: 'edge', ms: EDGE_WINDOW_MS };
      }
    }
    const prev = this.byIp.get(ip);
    // 마지막으로 틀린 지 오래됐으면 처음부터 센다
    const failed = (prev && prev.lastAt > t - LOCK_MS ? prev.failed : 0) + 1;
    if (failed >= MAX_TRIES) {
      this.byIp.set(ip, { failed: 0, lastAt: t, lockedUntil: t + LOCK_MS });
      lock ??= { kind: 'ip', ms: LOCK_MS };
    } else {
      this.byIp.set(ip, { failed, lastAt: t, lockedUntil: 0 });
    }
    this.prune(t);
    return { lock, left: failed >= MAX_TRIES ? 0 : MAX_TRIES - failed };
  }

  /**
   * 맞게 로그인하면 그 IP의 틀린 기록을 지운다
   * @param ip 요청한 사람의 IP
   */
  succeed(ip: string): void {
    this.byIp.delete(ip);
  }

  /** 기록이 너무 많으면 잠기지 않은 것부터 지운다 */
  private prune(t: number): void {
    if (this.byIp.size <= MAX_ENTRIES) return;
    for (const [ip, r] of this.byIp) {
      if (r.lockedUntil <= t) this.byIp.delete(ip);
      if (this.byIp.size <= MAX_ENTRIES / 2) break;
    }
  }
}

/**
 * 잠금을 사용자에게 보일 말로
 * @param lock 잠금
 * @param fresh 이번 시도로 막 잠겼는지
 */
export function lockMessage(lock: LoginLock, fresh: boolean): string {
  const min = Math.max(1, Math.ceil(lock.ms / 60_000));
  if (lock.kind === 'edge') return `밖에서 틀린 로그인이 많아 바깥 로그인을 ${min}분 동안 막았어요 · 맥에서는 그대로 들어올 수 있어요`;
  return fresh ? `${MAX_TRIES}번 틀려서 ${min}분 동안 로그인할 수 없어요` : `${MAX_TRIES}번 틀려서 로그인할 수 없어요 · ${min}분 뒤에 다시 시도하세요`;
}
