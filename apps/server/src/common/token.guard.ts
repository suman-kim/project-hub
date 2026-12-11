import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { HUB_CONFIG, HubConfig } from '../config/hub-config';
import { AuthService } from '../modules/auth/auth.service';
import { isEdgeRequest, sameOrigin } from './edge';
import { IS_PUBLIC } from './public.decorator';

export { sameOrigin } from './edge';

/**
 * 토큰이 맞는지 (길이가 다르면 바로 false, 같으면 시간이 일정한 비교)
 * @param expected Hub 토큰
 * @param given 요청에 실려 온 값
 */
export function tokenMatches(expected: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 모든 API의 기본 가드.
 * - 맥 안 요청: X-Hub-Token(hook·MCP·스크립트) 또는 로그인 쿠키(대시보드)
 * - 바깥 요청(HB-61, 공용 Caddy를 거친 요청): 로그인 쿠키만. 토큰은 받지 않는다
 */
@Injectable()
export class TokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    private readonly auth: AuthService,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const edge = isEdgeRequest(req);
    if (!edge && tokenMatches(this.config.token, req.headers['x-hub-token'])) return true;
    if (this.auth.verifyCookieHeader(req.headers.cookie)) {
      // 쿠키는 브라우저가 알아서 붙이므로, 데이터를 바꾸는 요청은 Hub 화면에서 온 것인지 확인한다.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !sameOrigin(req.headers.origin, req.headers.host, edge ? (this.config.edge?.origins ?? []) : null)) {
        throw new ForbiddenException('다른 사이트에서 온 요청이라 막았다');
      }
      return true;
    }
    throw new UnauthorizedException(edge ? '밖에서는 비밀번호로 로그인해야 한다' : '로그인하거나 X-Hub-Token을 보내야 한다');
  }
}
