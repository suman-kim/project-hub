import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { clientIp, isEdgeRequest } from '../../common/edge';
import { Public } from '../../common/public.decorator';
import { tokenMatches } from '../../common/token.guard';
import { ZodPipe } from '../../common/zod.pipe';
import { HUB_CONFIG, HubConfig } from '../../config/hub-config';
import { AuthService, MIN_PASSWORD, SESSION_COOKIE } from './auth.service';

const loginSchema = z.object({ password: z.string().min(1, '비밀번호를 입력하세요'), remember: z.boolean().default(true) });
const passwordSchema = z.object({ password: z.string().min(MIN_PASSWORD, `비밀번호는 ${MIN_PASSWORD}자 이상`) });

/**
 * 로그인 쿠키 속성. 바깥(https) 요청이면 Secure를 붙여 https로만 실려 가게 한다.
 * 맥 안(http://127.0.0.1)에서는 Secure를 붙이면 쿠키가 저장되지 않으므로 뺀다.
 * @param req 들어온 요청
 */
const cookieAttrs = (req: Request): string => `HttpOnly; SameSite=Strict; Path=/${isEdgeRequest(req) ? '; Secure' : ''}`;

@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
  ) {}

  /** 비밀번호를 아직 정하지 않았으면 맥 안에서만 Hub 토큰(~/.claude/hub-token)으로 들어온다 */
  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { cookie, maxAge } = await this.auth.login(body.password, body.remember, { ip: clientIp(req), edge: isEdgeRequest(req) });
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${cookie}; ${cookieAttrs(req)}${maxAge ? `; Max-Age=${maxAge}` : ''}`);
    return { ok: true, remember: !!maxAge };
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; ${cookieAttrs(req)}; Max-Age=0`);
  }

  @Public()
  @Get('me')
  me(@Req() req: Request) {
    // 바깥 요청은 토큰을 받지 않는다 (HB-61)
    const loggedIn = this.auth.verifyCookieHeader(req.headers.cookie) || (!isEdgeRequest(req) && tokenMatches(this.config.token, req.headers['x-hub-token']));
    return { loggedIn, passwordSet: this.auth.passwordSet };
  }

  /** 비밀번호 정하기·바꾸기. 바꾸면 모든 기기가 로그아웃된다 */
  @Put('password')
  @HttpCode(204)
  async setPassword(@Body(new ZodPipe(passwordSchema)) body: z.infer<typeof passwordSchema>) {
    await this.auth.setPassword(body.password);
  }
}
