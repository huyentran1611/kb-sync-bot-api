import { Controller, Get, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../../common/admin.guard.js';
import { DashboardService, type DashboardStats } from './dashboard.service.js';

@Controller('dashboard')
@UseGuards(AdminGuard)
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('stats')
  stats(): Promise<DashboardStats> {
    return this.dashboard.stats();
  }
}
