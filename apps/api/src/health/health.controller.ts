import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/decorators';

@Controller('v1')
export class HealthController {
  @Public()
  @Get('health')
  health(): { status: 'ok'; mode: 'simulated' } {
    return { status: 'ok', mode: 'simulated' };
  }
}
