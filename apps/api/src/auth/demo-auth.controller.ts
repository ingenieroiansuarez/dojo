import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Post,
} from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/config';
import { ProblemException } from '../common/problem';
import data from '../demo/demo-data.json';
import { Public } from './decorators';
import { TokenService } from './token.service';

/**
 * Synthetic persona login for the private demo (D07-19). Not production auth: disabled unless
 * MAS_ENV is local|test|demo (config refuses anything else at boot).
 */
@Controller('v1/auth')
export class DemoAuthController {
  constructor(
    private readonly tokens: TokenService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Post('demo-login')
  @HttpCode(HttpStatus.OK)
  async demoLogin(@Body() body: unknown): Promise<{
    access_token: string;
    token_type: 'Bearer';
    expires_in: number;
    mode: 'simulated';
  }> {
    if (!['local', 'test', 'demo'].includes(this.config.env)) throw new NotFoundException();
    const persona =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>).persona
        : undefined;
    const match =
      typeof persona === 'string' ? data.personas.find((p) => p.key === persona) : undefined;
    if (!match) throw new ProblemException(HttpStatus.UNAUTHORIZED, 'Unknown demo persona');
    const { token, expiresIn } = await this.tokens.issueDemoToken(match.accountId);
    return { access_token: token, token_type: 'Bearer', expires_in: expiresIn, mode: 'simulated' };
  }
}
