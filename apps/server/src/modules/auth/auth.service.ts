import { ForbiddenException, HttpException, HttpStatus, Inject, Injectable, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { Repository } from 'typeorm';
import { tokenMatches } from '../../common/token.guard';
import { HUB_CONFIG, HubConfig } from '../../config/hub-config';
import { HubSetting } from '../settings/hub-setting.entity';
import { LoginThrottle, lockMessage } from './login-throttle';

export const SESSION_COOKIE = 'hub_session';
const KEY = 'auth';
export const REMEMBER_SECONDS = 30 * 86_400;
/** 새로 정하는 비밀번호의 최소 길이. 바깥 주소로 열리므로 길게 둔다 (HB-61) */
export const MIN_PASSWORD = 12;

/** hub_settings의 auth 값 */
interface AuthState {
  /** scrypt(비밀번호, salt) hex. 아직 정하지 않았으면 null이고, 그동안은 맥 안에서만 Hub 토큰으로 들어온다 */
  passwordHash: string | null;
  /** scrypt에 쓰는 salt (hex) */
  salt: string;
  /** 세션 쿠키 서명 키. 비밀번호를 바꾸면 새로 만들어 모든 기기를 로그아웃시킨다 */
  secret: string;
}

/** 로그인을 시도한 곳 */
export interface LoginFrom {
  /** 요청한 사람의 IP. 잠금을 IP마다 건다 */
  ip: string;
  /** 바깥(공용 Caddy를 거친) 요청인지 */
  edge: boolean;
}

/** 대시보드 로그인. hook·MCP·스크립트는 지금처럼 X-Hub-Token을 쓴다 */
@Injectable()
export class AuthService implements OnModuleInit {
  private state: AuthState;
  /** IP별 로그인 잠금 */
  private readonly throttle = new LoginThrottle();

  constructor(
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    @InjectRepository(HubSetting) private readonly settings: Repository<HubSetting>,
  ) {}

  async onModuleInit(): Promise<void> {
    const row = await this.settings.findOneBy({ key: KEY });
    const saved = row?.value as (AuthState & { failed?: unknown; lockedUntil?: unknown }) | undefined;
    // 예전에는 잠금(failed, lockedUntil)도 여기 두었다. 이제 IP별로 메모리에 두므로 읽을 때 뺀다.
    this.state = saved
      ? { passwordHash: saved.passwordHash, salt: saved.salt, secret: saved.secret }
      : { passwordHash: null, salt: randomBytes(16).toString('hex'), secret: randomBytes(32).toString('hex') };
    if (!saved || 'failed' in saved || 'lockedUntil' in saved) await this.save();
  }

  get passwordSet(): boolean {
    return !!this.state.passwordHash;
  }

  /**
   * 맞으면 쿠키 값을 돌려준다. 한 IP가 5번 틀리면 그 IP를 10분 잠근다.
   * 바깥 요청은 비밀번호로만 들어온다. 비밀번호를 정하기 전이면 바깥 로그인을 받지 않는다.
   * @param password 입력한 비밀번호 (비밀번호를 정하기 전 맥 안에서는 Hub 토큰)
   * @param remember 이 기기에서 30일 동안 로그인을 유지할지
   * @param from 로그인을 시도한 곳
   */
  async login(password: string, remember: boolean, from: LoginFrom = { ip: '127.0.0.1', edge: false }): Promise<{ cookie: string; maxAge: number | null }> {
    const lock = this.throttle.lockOf(from.ip, from.edge);
    if (lock) throw new HttpException(lockMessage(lock, false), HttpStatus.TOO_MANY_REQUESTS);
    if (from.edge && !this.state.passwordHash) {
      throw new ForbiddenException('밖에서 로그인하려면 맥에서 비밀번호를 먼저 정해야 해요 (pnpm hub:password)');
    }
    const ok = this.state.passwordHash ? this.matches(password) : tokenMatches(this.config.token, password);
    if (!ok) {
      const r = this.throttle.fail(from.ip, from.edge);
      if (r.lock) throw new HttpException(lockMessage(r.lock, true), HttpStatus.TOO_MANY_REQUESTS);
      throw new UnauthorizedException(`비밀번호가 맞지 않아요 · ${r.left}번 남았어요`);
    }
    this.throttle.succeed(from.ip);
    const maxAge = remember ? REMEMBER_SECONDS : null;
    // 쿠키를 저장하지 않는 세션 쿠키여도 서버 쪽 만료는 하루로 둔다.
    return { cookie: this.sign(Date.now() + (maxAge ?? 86_400) * 1000), maxAge };
  }

  /**
   * 비밀번호를 정하거나 바꾼다. 서명 키도 새로 만들어 모든 기기를 로그아웃시킨다
   * @param password 새 비밀번호 (MIN_PASSWORD자 이상은 컨트롤러에서 확인한다)
   */
  async setPassword(password: string): Promise<void> {
    this.state.salt = randomBytes(16).toString('hex');
    this.state.passwordHash = scryptSync(password, this.state.salt, 32).toString('hex');
    this.state.secret = randomBytes(32).toString('hex');
    await this.save();
  }

  /** Cookie 헤더에서 세션을 확인한다 */
  verifyCookieHeader(header: string | undefined): boolean {
    const value = header
      ?.split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${SESSION_COOKIE}=`))
      ?.slice(SESSION_COOKIE.length + 1);
    if (!value) return false;
    const [payload, sig] = value.split('.');
    if (!payload || !sig) return false;
    const expected = this.hmac(payload);
    if (expected.length !== sig.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return false;
    try {
      return (JSON.parse(Buffer.from(payload, 'base64url').toString()) as { exp: number }).exp > Date.now();
    } catch {
      return false;
    }
  }

  private matches(password: string): boolean {
    const given = scryptSync(password, this.state.salt, 32);
    const stored = Buffer.from(this.state.passwordHash!, 'hex');
    return given.length === stored.length && timingSafeEqual(given, stored);
  }

  private sign(exp: number): string {
    const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url');
    return `${payload}.${this.hmac(payload)}`;
  }

  private hmac(payload: string): string {
    return createHmac('sha256', this.state.secret).update(payload).digest('base64url');
  }

  private async save(): Promise<void> {
    await this.settings.save({ key: KEY, value: this.state });
  }
}
